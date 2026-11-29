/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Button, Input, Message, Spin, Dropdown, Menu, Popover, Radio, Tooltip } from '@arco-design/web-react';
import {
  Send,
  NetworkTree,
  Robot,
  User,
  FolderClose,
  Peoples,
  Time,
  Plus,
  Loading,
  Close,
  Setting,
  Left,
  Right,
  Edit,
  BookOne,
  Copy,
} from '@icon-park/react';
import classNames from 'classnames';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { ipcBridge } from '@/common';
import type { ToolMessage } from '@/common/chat/normalizeToolCall';
import { stripTaskBreakdownPrompt } from '@/common/chat/slash/antigravityCommands';
import { OrgMessageContent } from './teamChat/OrgMessageContent';
import { useOrgStore, type AutoApprovePermissionsMode } from '../store/useOrgStore';
import { OrgModelSelector } from './OrgModelSelector';
import { runAgentTurn, buildAgentSystemContext, type OrgChatTarget } from '../utils/agentTurn';
import { OrgMasterFolderModal } from './OrgMasterFolderModal';
import { OrgProposalCard, type StructureProposalData } from './OrgProposalCard';
import { OrgTeamChatHeader } from './teamChat/OrgTeamChatHeader';
import { OrgTeamChatSlot } from './teamChat/OrgTeamChatSlot';
import teamChatStyles from './teamChat/TeamChat.module.css';
import type { OrgTeamChatViewMode } from './teamChat/types';
import OrgEntityEditModal from './OrgEntityEditModal';
import { MemberKnowledgePanel } from '@/renderer/components/knowledge';
import {
  setupOrgToolBridgeListener,
  onStructureProposed,
  onAskUser,
  handleUserAnswerAsk,
  type AskUserPayload,
} from '../store/orgToolExecutor';
import { onOrgPermissionRequested, type OrgPermissionRequest } from '../utils/orgDelegationEngine';
import { useModelProviderList } from '@/renderer/hooks/agent/useModelProviderList';
import { computeAutoTitle } from '../utils/orgCoherence';
import { listProjectTeamMembers, teamRoster } from '../utils/orgRoster';
import type {
  OrgConversation,
  OrgConversationMessage,
  OrgAgentModelConfig,
  OrgCreatedEntityRef,
  OrgAgentMember,
  OrgTeamNode,
} from '@/types/organization';

export interface OrgChatErrorPanelProps {
  error: string | null;
  onDismiss: () => void;
}

export const OrgChatErrorPanel: React.FC<OrgChatErrorPanelProps> = ({ error, onDismiss }) => {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <div
      role='alert'
      className='mx-24px mt-16px flex items-center justify-between gap-8px rounded-8px border border-red-500/30 bg-red-500/10 px-12px py-8px text-12px text-red-300 shrink-0'
    >
      <span className='truncate'>
        {t('team.organization.openChatFailed', {
          defaultValue: 'Could not open this chat: {{error}}',
          error,
        })}
      </span>
      <Button
        type='text'
        size='mini'
        className='!text-red-300 hover:!text-red-200 shrink-0'
        aria-label={t('team.organization.dismiss', { defaultValue: 'Dismiss' })}
        onClick={onDismiss}
      >
        <Close size={12} theme='outline' />
      </Button>
    </div>
  );
};

export const OrgChatView: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const {
    hierarchy,
    projects,
    members: storeMembers = [],
    conversations,
    selectedConversationId,
    selectedTeamId,
    selectedProjectId,
    setSelectedConversationId,
    setOrgViewMode,
    setSelectedDepartment,
    setSelectedTeam,
    setSelectedProject,
    addOrgConversation,
    addDepartment,
    addSubTeam,
    addOrgProject,
    upsertOrgProject,
    addTeamMember,
    updateTeamMember,
    updateNodeStatus,
    touchNodeActivity,
    updateAgentModel,
    updateRootCeo,
    openChatError,
    clearOpenChatError,
    autoApprovePermissions = 'off',
    setAutoApprovePermissions = () => {},
  } = useOrgStore();

  const [inputPrompt, setInputPrompt] = useState('');
  const [isExecuting, setIsExecuting] = useState(false);
  const [liveStepText, setLiveStepText] = useState<string | null>(null);
  const [liveToolMessages, setLiveToolMessages] = useState<ToolMessage[]>([]);
  const [isMasterModalOpen, setIsMasterModalOpen] = useState(false);
  const [streamingContent, setStreamingContent] = useState<string>('');
  const [errorState, setErrorState] = useState<{ message: string; threadId: string } | null>(null);
  const [draftsByThreadId, setDraftsByThreadId] = useState<Record<string, string>>({});
  const [activeProposal, setActiveProposal] = useState<StructureProposalData | null>(null);
  const [activeAskLineup, setActiveAskLineup] = useState<AskUserPayload | null>(null);
  const [permissionQueue, setPermissionQueue] = useState<OrgPermissionRequest[]>([]);
  const [editingMember, setEditingMember] = useState<OrgAgentMember | null>(null);
  const [knowledgeMember, setKnowledgeMember] = useState<OrgAgentMember | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const cancelRef = useRef<(() => Promise<void>) | null>(null);
  const lastAskUserPayloadRef = useRef<AskUserPayload | null>(null);

  const copyToClipboard = async (text: string, id: string) => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore copy failure
    }
  };

  useEffect(() => {
    const unsubBridge = setupOrgToolBridgeListener();
    const unsubProposal = onStructureProposed((proposal) => {
      setActiveProposal(proposal);
    });
    const unsubAskUser = onAskUser((payload) => {
      lastAskUserPayloadRef.current = payload;
      const members = payload.suggestedMembers || payload.members;
      if (payload.asked && members) {
        setActiveAskLineup(payload);
      }
    });
    const unsubPermission = onOrgPermissionRequested((req) => {
      if (!req) return;
      setPermissionQueue((prev) => {
        if (prev.some((p) => p.id === req.id)) return prev;
        return [...prev, req];
      });
    });
    let unsubLive: (() => void) | undefined;
    try {
      unsubLive = ipcBridge.org.onLiveStep((data) => {
        if (data.step) {
          setLiveStepText(`[${data.tool || 'Org Tool'}] ${data.step}`);
        }
      });
    } catch {}

    return () => {
      unsubBridge();
      unsubProposal();
      unsubAskUser();
      unsubPermission();
      unsubLive?.();
    };
  }, []);

  const activePermission = permissionQueue[0] || null;

  const handleResolvePermission = useCallback(
    async (optionId?: string) => {
      if (permissionQueue.length === 0) return;
      const currentReq = permissionQueue[0];
      setPermissionQueue((prev) => prev.slice(1));
      try {
        await currentReq.respond(optionId);
      } catch (err) {
        console.error('Failed to respond to permission request', err);
      }
    },
    [permissionQueue]
  );

  // Active conversation: selected from sidebar or the latest Root CEO conversation
  const activeConversation = useMemo<OrgConversation | undefined>(() => {
    if (selectedConversationId) {
      return conversations.find((c) => c.id === selectedConversationId);
    }
    // Default to the newest ceo_directive conversation if available
    return conversations
      .filter((c) => c.type === 'ceo_directive' && !c.projectId)
      .toSorted((a, b) => b.timestamp - a.timestamp)[0];
  }, [conversations, selectedConversationId]);

  // Bound project if active conversation is targeted to a specific project
  const activeProject = useMemo(() => {
    if (!activeConversation?.projectId) return undefined;
    return projects.find((p) => p.id === activeConversation.projectId);
  }, [activeConversation?.projectId, projects]);

  const activeDept = useMemo(() => {
    if (activeProject) {
      return hierarchy.departments.find((d) => d.id === activeProject.departmentId);
    }
    if (activeConversation?.targetNodeId && activeConversation.targetNodeId !== 'root-ceo') {
      return hierarchy.departments.find((d) => d.id === activeConversation.targetNodeId);
    }
    return undefined;
  }, [activeProject, activeConversation?.targetNodeId, hierarchy.departments]);

  // Specific agent target if this is a direct 1:1 chat
  const activeTargetAgent = useMemo<import('@/types/organization').OrgAgentMember | undefined>(() => {
    if (!activeConversation?.targetAgentId) return undefined;
    const targetId = activeConversation.targetAgentId;
    if (hierarchy.rootCeo.ceoAgent.id === targetId) return hierarchy.rootCeo.ceoAgent;
    if (hierarchy.rootCeo.chiefOfStaffAgent?.id === targetId) return hierarchy.rootCeo.chiefOfStaffAgent;
    for (const dept of hierarchy.departments) {
      if (dept.departmentCeoAgent.id === targetId) return dept.departmentCeoAgent;
      if (dept.pmAgent?.id === targetId) return dept.pmAgent;
      for (const team of dept.teams) {
        if (team.teamLeadAgent.id === targetId) return team.teamLeadAgent;
        if (team.hrCoordinatorAgent?.id === targetId) return team.hrCoordinatorAgent;
        const spec = team.specialistMembers.find((m) => m.id === targetId || m.canonicalAgentId === targetId);
        if (spec) return spec;
      }
    }
    return undefined;
  }, [activeConversation?.targetAgentId, hierarchy]);

  const activeTeam = useMemo(() => {
    if (selectedTeamId) {
      for (const dept of hierarchy.departments) {
        const team = dept.teams.find((tm) => tm.id === selectedTeamId);
        if (team) return team;
      }
    }
    if (activeConversation?.teamId) {
      for (const dept of hierarchy.departments) {
        const team = dept.teams.find((tm) => tm.id === activeConversation.teamId);
        if (team) return team;
      }
    }
    if (activeTargetAgent) {
      for (const dept of hierarchy.departments) {
        for (const team of dept.teams) {
          if (
            team.teamLeadAgent.id === activeTargetAgent.id ||
            team.hrCoordinatorAgent?.id === activeTargetAgent.id ||
            team.specialistMembers.some(
              (m) => m.id === activeTargetAgent.id || m.canonicalAgentId === activeTargetAgent.id
            )
          ) {
            return team;
          }
        }
      }
    }
    if (activeProject && activeProject.teamIds && activeProject.teamIds.length > 0) {
      for (const dept of hierarchy.departments) {
        const team = dept.teams.find((tm) => activeProject.teamIds.includes(tm.id));
        if (team) return team;
      }
    }
    return undefined;
  }, [selectedTeamId, activeConversation?.teamId, activeTargetAgent, activeProject, hierarchy.departments]);

  const handleSaveMember = useCallback(() => {
    setEditingMember(null);
  }, []);

  const activeProjectHead = useMemo(() => {
    if (!activeProject) return undefined;
    if (activeTeam?.teamLeadAgent) return activeTeam.teamLeadAgent;
    if (activeProject.teamIds.length > 0 && activeDept) {
      const team = activeDept.teams.find((tm) => activeProject.teamIds.includes(tm.id));
      if (team?.teamLeadAgent) return team.teamLeadAgent;
    }
    return activeDept?.departmentCeoAgent || activeDept?.pmAgent;
  }, [activeProject, activeDept, activeTeam]);

  const { providers, getAvailableModels, formatModelLabel } = useModelProviderList();

  const firstAvailableConfiguredModel = useMemo<OrgAgentModelConfig | undefined>(() => {
    for (const provider of providers ?? []) {
      const models = getAvailableModels(provider);
      if (models.length > 0) {
        return {
          providerId: provider.id,
          modelId: models[0],
          modelName: formatModelLabel ? formatModelLabel(provider, models[0]) : models[0],
        };
      }
    }
    return undefined;
  }, [providers, getAvailableModels, formatModelLabel]);

  const currentTargetAgent =
    activeTargetAgent ||
    activeProjectHead ||
    activeTeam?.teamLeadAgent ||
    activeDept?.departmentCeoAgent ||
    hierarchy.rootCeo.ceoAgent;

  const currentAgentModel: OrgAgentModelConfig | undefined = useMemo(() => {
    // 0. Explicit model on active project
    if (activeProject?.model?.modelId) {
      return activeProject.model;
    }

    // 1. Explicit model on current target agent (skip stale hardcoded seed — Step 1e)
    if (currentTargetAgent.model?.modelId && currentTargetAgent.model.modelId !== 'claude-3-7-sonnet') {
      return currentTargetAgent.model;
    }

    // 2. Custom or assigned model on Root CEO (skip stale hardcoded seed — Step 1e)
    if (hierarchy.rootCeo.ceoAgent.model?.modelId && hierarchy.rootCeo.ceoAgent.model.modelId !== 'claude-3-7-sonnet') {
      return hierarchy.rootCeo.ceoAgent.model;
    }

    // 3. First available model from user's configured providers
    if (firstAvailableConfiguredModel) {
      return firstAvailableConfiguredModel;
    }

    // 4. No model configured — return undefined so the UI can show a prompt
    return undefined;
  }, [currentTargetAgent, hierarchy.rootCeo.ceoAgent.model, firstAvailableConfiguredModel]);

  const activeWorkspacePaths = useMemo(() => {
    const assignedPaths = activeProject?.workspacePaths?.length
      ? activeProject.workspacePaths
      : activeTeam?.workspacePaths?.length
        ? activeTeam.workspacePaths
        : [];
    const legacyPath =
      activeProject?.workspacePath ||
      activeProject?.path ||
      activeTargetAgent?.workspacePath ||
      activeTeam?.workspacePath;
    return [...new Set((assignedPaths.length > 0 ? assignedPaths : legacyPath ? [legacyPath] : []).filter(Boolean))];
  }, [activeProject, activeTargetAgent, activeTeam]);

  const activeWorkspacePath = useMemo(() => {
    const raw =
      activeWorkspacePaths.length > 1
        ? hierarchy.rootCeo.workspacePath || activeWorkspacePaths[0]
        : activeWorkspacePaths[0] || activeDept?.workspacePath || hierarchy.rootCeo.workspacePath;
    return raw && raw !== 'workspace' ? raw : null;
  }, [activeWorkspacePaths, activeDept?.workspacePath, hierarchy.rootCeo.workspacePath]);

  // Unified target for the active thread. Every send goes through runAgentTurn
  // with this target; the CEO is just another target type.
  const activeChatTarget = useMemo<OrgChatTarget>(() => {
    const rootCeoId = hierarchy.rootCeo.ceoAgent.id;
    if (!activeConversation) return { type: 'ceo', id: rootCeoId };
    if (activeConversation.targetAgentId === rootCeoId || activeConversation.targetNodeId === 'root-ceo') {
      return { type: 'ceo', id: rootCeoId };
    }
    if (activeConversation.projectId) {
      return { type: 'project_head', id: activeConversation.projectId };
    }
    if (activeDept && activeConversation.targetAgentId === activeDept.departmentCeoAgent.id) {
      return { type: 'department_head', id: activeDept.id };
    }
    return { type: 'member', id: currentTargetAgent.id };
  }, [activeConversation, activeDept, currentTargetAgent.id, hierarchy.rootCeo.ceoAgent.id]);

  const isCeoChat = activeChatTarget.type === 'ceo';

  const allAgentMembers = useMemo(() => {
    const membersList: OrgAgentMember[] = [];
    if (hierarchy.rootCeo.ceoAgent) membersList.push(hierarchy.rootCeo.ceoAgent);
    if (hierarchy.rootCeo.chiefOfStaffAgent) membersList.push(hierarchy.rootCeo.chiefOfStaffAgent);
    for (const department of hierarchy.departments) {
      if (department.departmentCeoAgent) membersList.push(department.departmentCeoAgent);
      if (department.pmAgent) membersList.push(department.pmAgent);
      for (const team of department.teams) membersList.push(...teamRoster(team));
    }
    const seenIds = new Set(membersList.map((m) => m.id));
    for (const m of storeMembers || []) {
      if (!seenIds.has(m.id)) {
        seenIds.add(m.id);
        membersList.push(m);
      }
    }
    return membersList;
  }, [hierarchy, storeMembers]);

  const effectiveTeam = useMemo<OrgTeamNode | undefined>(() => {
    if (activeTeam) return activeTeam;
    if (activeProject) {
      const lead = activeProjectHead || {
        id: `lead-${activeProject.id}`,
        canonicalAgentId: `canonical-lead-${activeProject.id}`,
        name: 'Project Lead',
        role: 'project_manager',
        assignedTeamIds: [],
        lastActiveAt: null,
        status: 'idle',
      };
      return {
        id: activeProject.id,
        departmentId: activeProject.departmentId,
        name: activeProject.name,
        teamLeadAgent: lead,
        specialistMembers: [],
        status: 'idle',
        lastActiveAt: null,
        workspacePath: activeProject.workspacePath,
      };
    }
    return undefined;
  }, [activeTeam, activeProject, activeProjectHead]);

  const teamMembers = useMemo<OrgAgentMember[]>(() => {
    if (!effectiveTeam && !activeProject) return [];
    const membersList: OrgAgentMember[] = [];
    const seenIds = new Set<string>();

    if (effectiveTeam?.teamLeadAgent) {
      membersList.push({ ...effectiveTeam.teamLeadAgent, role: effectiveTeam.teamLeadAgent.role || 'lead' });
      seenIds.add(effectiveTeam.teamLeadAgent.id);
      if (effectiveTeam.teamLeadAgent.canonicalAgentId) seenIds.add(effectiveTeam.teamLeadAgent.canonicalAgentId);
    }
    if (effectiveTeam?.hrCoordinatorAgent) {
      membersList.push({ ...effectiveTeam.hrCoordinatorAgent, role: effectiveTeam.hrCoordinatorAgent.role || 'hr' });
      seenIds.add(effectiveTeam.hrCoordinatorAgent.id);
      if (effectiveTeam.hrCoordinatorAgent.canonicalAgentId)
        seenIds.add(effectiveTeam.hrCoordinatorAgent.canonicalAgentId);
    }
    if (effectiveTeam?.specialistMembers) {
      for (const spec of effectiveTeam.specialistMembers) {
        if (!seenIds.has(spec.id) && (!spec.canonicalAgentId || !seenIds.has(spec.canonicalAgentId))) {
          membersList.push({ ...spec, role: spec.role || 'specialist' });
          seenIds.add(spec.id);
          if (spec.canonicalAgentId) seenIds.add(spec.canonicalAgentId);
        }
      }
    }

    if (activeProject) {
      const projMembers = listProjectTeamMembers(activeProject, activeDept, allAgentMembers);
      for (const m of projMembers) {
        if (!seenIds.has(m.id) && (!m.canonicalAgentId || !seenIds.has(m.canonicalAgentId))) {
          membersList.push({ ...m, role: m.role || 'specialist' });
          seenIds.add(m.id);
          if (m.canonicalAgentId) seenIds.add(m.canonicalAgentId);
        }
      }
    }
    return membersList;
  }, [effectiveTeam, activeProject, activeDept, allAgentMembers]);

  const [teamViewMode, setTeamViewModeState] = useState<OrgTeamChatViewMode>('parallel');
  const [activeMemberId, setActiveMemberId] = useState<string>('');
  const [executingMemberIds, setExecutingMemberIds] = useState<Record<string, boolean>>({});
  const [memberLiveSteps, setMemberLiveSteps] = useState<Record<string, string | null>>({});
  const [memberStreaming, setMemberStreaming] = useState<Record<string, string>>({});
  const [memberLiveTools, setMemberLiveTools] = useState<Record<string, ToolMessage[]>>({});

  const teamScrollContainerRef = useRef<HTMLDivElement>(null);
  const memberSlotRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!effectiveTeam) return;
    if (teamMembers.length <= 1) {
      setTeamViewModeState('single');
      return;
    }
    try {
      const stored = localStorage.getItem(`org-team-view-mode-${effectiveTeam.id}`);
      if (stored === 'single') setTeamViewModeState('single');
      else setTeamViewModeState('parallel');
    } catch {
      setTeamViewModeState('parallel');
    }
  }, [effectiveTeam?.id, teamMembers.length]);

  const setTeamViewMode = useCallback(
    (mode: OrgTeamChatViewMode) => {
      setTeamViewModeState(mode);
      if (effectiveTeam) {
        try {
          localStorage.setItem(`org-team-view-mode-${effectiveTeam.id}`, mode);
        } catch {}
      }
    },
    [effectiveTeam]
  );

  const memberSelectionContextRef = useRef('');
  useEffect(() => {
    const context = `${effectiveTeam?.id}:${activeConversation?.id}:${activeTargetAgent?.id}`;
    const contextChanged = memberSelectionContextRef.current !== context;
    memberSelectionContextRef.current = context;
    setActiveMemberId((previous) => {
      if (
        (contextChanged || !teamMembers.some((m) => m.id === previous)) &&
        activeTargetAgent &&
        teamMembers.some((m) => m.id === activeTargetAgent.id)
      ) {
        return activeTargetAgent.id;
      }
      return teamMembers.some((m) => m.id === previous) ? previous : teamMembers[0]?.id || '';
    });
  }, [effectiveTeam?.id, activeConversation?.id, activeTargetAgent?.id, teamMembers]);

  const activeMemberIdx = teamMembers.findIndex((m) => m.id === activeMemberId);
  const currentMember = teamMembers[activeMemberIdx] || teamMembers[0];
  const hasPrev = teamMembers.length > 1 && activeMemberIdx > 0;
  const hasNext = teamMembers.length > 1 && activeMemberIdx < teamMembers.length - 1;

  const scrollToPrev = useCallback(() => {
    if (activeMemberIdx > 0) {
      setActiveMemberId(teamMembers[activeMemberIdx - 1].id);
    }
  }, [activeMemberIdx, teamMembers]);

  const scrollToNext = useCallback(() => {
    if (activeMemberIdx < teamMembers.length - 1) {
      setActiveMemberId(teamMembers[activeMemberIdx + 1].id);
    }
  }, [activeMemberIdx, teamMembers]);

  const [canScrollParallelLeft, setCanScrollParallelLeft] = useState(false);
  const [canScrollParallelRight, setCanScrollParallelRight] = useState(false);

  const checkParallelScroll = useCallback(() => {
    const el = teamScrollContainerRef.current;
    if (!el) return;
    const { scrollLeft, scrollWidth, clientWidth } = el;
    setCanScrollParallelLeft(scrollLeft > 10);
    setCanScrollParallelRight(scrollLeft + clientWidth < scrollWidth - 10);
  }, []);

  const scrollParallel = useCallback((direction: 'left' | 'right') => {
    const el = teamScrollContainerRef.current;
    if (!el) return;
    const slotWidth = 380;
    el.scrollBy({
      left: direction === 'left' ? -slotWidth : slotWidth,
      behavior: 'smooth',
    });
  }, []);

  useEffect(() => {
    if (teamViewMode !== 'parallel') return;
    const el = teamScrollContainerRef.current;
    if (!el) return;
    checkParallelScroll();
    el.addEventListener('scroll', checkParallelScroll, { passive: true });
    window.addEventListener('resize', checkParallelScroll);
    return () => {
      el.removeEventListener('scroll', checkParallelScroll);
      window.removeEventListener('resize', checkParallelScroll);
    };
  }, [teamViewMode, teamMembers.length, checkParallelScroll]);

  useEffect(() => {
    if (!effectiveTeam || teamMembers.length <= 1) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        if (teamViewMode === 'single') {
          scrollToPrev();
        } else {
          scrollParallel('left');
        }
      } else if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        if (teamViewMode === 'single') {
          scrollToNext();
        } else {
          scrollParallel('right');
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTeam, teamMembers.length, teamViewMode, scrollToPrev, scrollToNext, scrollParallel]);

  const handleSelectMemberTab = useCallback(
    (memberId: string) => {
      setActiveMemberId(memberId);
      if (teamViewMode === 'parallel') {
        memberSlotRefs.current[memberId]?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
      }
    },
    [teamViewMode]
  );

  const getMemberConversation = useCallback(
    (member: OrgAgentMember): OrgConversation => {
      if (
        activeConversation &&
        activeConversation.type === 'agent_direct' &&
        activeConversation.targetAgentId === member.id
      ) {
        return activeConversation;
      }

      if (activeConversation && activeConversation.type === 'team_execution') {
        if (effectiveTeam && member.id === effectiveTeam.teamLeadAgent.id) {
          return activeConversation;
        }
        const sessionScopedId = `conv-${activeConversation.id}-${member.id}`;
        const sessionConv = conversations.find((c) => c.id === sessionScopedId);
        if (sessionConv) return sessionConv;

        return {
          id: sessionScopedId,
          title: `${member.name} - Chat`,
          type: 'agent_direct',
          sourceNodeId: effectiveTeam?.id || 'root-ceo',
          targetNodeId: member.id,
          teamId: effectiveTeam?.id,
          projectId: activeConversation.projectId,
          targetAgentId: member.id,
          targetRole: member.role,
          targetAgentName: member.name,
          targetAgentModel: member.model,
          timestamp: Date.now(),
          summary: '',
          messages: [],
        };
      }

      const match = conversations.find(
        (c) =>
          c.targetAgentId === member.id &&
          (activeProject ? c.projectId === activeProject.id : true) &&
          (effectiveTeam ? c.teamId === effectiveTeam.id || c.sourceNodeId === effectiveTeam.id : true)
      );
      if (match) return match;

      return {
        id: `conv-${effectiveTeam?.id || activeProject?.id || 'team'}-${member.id}`,
        title: `${member.name} - Chat`,
        type: 'agent_direct',
        sourceNodeId: effectiveTeam?.id || activeProject?.id || 'root-ceo',
        targetNodeId: member.id,
        teamId: effectiveTeam?.id,
        projectId: activeProject?.id,
        targetAgentId: member.id,
        targetRole: member.role,
        targetAgentName: member.name,
        targetAgentModel: member.model,
        timestamp: Date.now(),
        summary: '',
        messages: [],
      };
    },
    [activeConversation, conversations, effectiveTeam, activeProject]
  );

  const handleSendMemberMessage = useCallback(
    async (member: OrgAgentMember, promptText: string) => {
      const prompt = promptText.trim();
      if (!prompt || executingMemberIds[member.id]) return;

      const conv = getMemberConversation(member);
      setExecutingMemberIds((prev) => ({ ...prev, [member.id]: true }));
      setMemberLiveSteps((prev) => ({
        ...prev,
        [member.id]: t('team.organization.startingAgent', {
          defaultValue: 'Starting {{agent}}...',
          agent: member.name,
        }),
      }));
      setMemberStreaming((prev) => ({ ...prev, [member.id]: '' }));
      setMemberLiveTools((prev) => ({ ...prev, [member.id]: [] }));
      updateNodeStatus(member.id, 'working');
      const turnStartedAt = Date.now();

      const userMessage: OrgConversationMessage = {
        id: `msg-${Date.now()}-u`,
        sender: 'User',
        role: 'user',
        content: prompt,
        timestamp: Date.now(),
      };

      const cleanMessages = conv.messages || [];
      const updatedMessages = [...cleanMessages, userMessage];
      const interimConversation: OrgConversation = {
        ...conv,
        messages: updatedMessages,
        timestamp: Date.now(),
      };
      addOrgConversation(interimConversation);

      const resolvedModel =
        member.model && member.model.modelId !== 'claude-3-7-sonnet' ? member.model : firstAvailableConfiguredModel;

      const targetAgent: OrgAgentMember = {
        ...member,
        model: resolvedModel || member.model,
        assistant_backend:
          member.assistant_backend === 'acp' && (!resolvedModel || resolvedModel.modelId !== 'claude-3-7-sonnet')
            ? 'aionrs'
            : member.assistant_backend || 'aionrs',
      };

      const activeWorkspace =
        activeWorkspacePath ||
        activeProject?.workspacePath ||
        activeProject?.path ||
        activeTeam?.workspacePath ||
        targetAgent.workspacePath ||
        hierarchy.rootCeo.workspacePath ||
        'workspace';

      const systemContext = buildAgentSystemContext({
        agent: targetAgent,
        projectName: activeProject?.name,
        projectGoal: activeProject?.goal || activeProject?.description,
        workspacePath: activeWorkspace,
        workspacePaths: activeWorkspacePaths,
        departmentName: activeDept?.name,
        roleLabel: targetAgent.title || targetAgent.role,
      });

      let accumulatedText = '';
      let finalSynthesis = '';
      let capturedToolMessages: ToolMessage[] = [];
      let capturedDurationMs: number | undefined;
      let lastMemberBackendConvId: string | undefined = conv.backendConversationId;
      const memberTarget: OrgChatTarget = { type: 'member', id: member.id };
      const memberAbortController = new AbortController();

      try {
        const { events } = runAgentTurn({
          hierarchy,
          projects,
          threadId: interimConversation.id,
          target: memberTarget,
          userText: prompt,
          agent: targetAgent,
          workspacePath: activeWorkspace,
          systemContext,
          conversation: interimConversation,
          isCeo: false,
          onNodeStatusUpdate: updateNodeStatus,
          signal: memberAbortController.signal,
        });

        for await (const event of events) {
          switch (event.type) {
            case 'step':
              if (event.data.step) {
                const stepStr = `${event.data.step.fromName} -> ${event.data.step.toName}: ${event.data.step.message}`;
                setMemberLiveSteps((prev) => ({ ...prev, [member.id]: stepStr }));
              }
              break;
            case 'tool-activity':
              if (event.data.toolMessages) {
                capturedToolMessages = event.data.toolMessages;
                setMemberLiveTools((prev) => ({ ...prev, [member.id]: event.data.toolMessages || [] }));
              }
              break;
            case 'text-delta':
              if (event.data.text) {
                accumulatedText += event.data.text;
                setMemberStreaming((prev) => ({ ...prev, [member.id]: accumulatedText }));
              }
              break;
            case 'created-entities':
              if (event.data.createdEntities) {
                const {
                  departments,
                  teams,
                  projects: createdProjects,
                  members: createdMembers,
                } = event.data.createdEntities;
                if (departments?.length) {
                  for (const d of departments) await addDepartment(d);
                }
                if (teams?.length) {
                  for (const { departmentId, team } of teams) addSubTeam(departmentId, team);
                }
                if (createdProjects?.length) {
                  for (const p of createdProjects) await addOrgProject(p);
                }
                if (createdMembers?.length) {
                  for (const { teamId, member: m } of createdMembers) addTeamMember(teamId, m);
                }
              }
              break;
            case 'error':
              throw new Error(event.data.error || 'Unknown error');
            case 'done':
              finalSynthesis = event.data.finalSynthesis || accumulatedText;
              if (event.data.toolMessages?.length) {
                capturedToolMessages = event.data.toolMessages;
              }
              if (typeof event.data.durationMs === 'number') {
                capturedDurationMs = event.data.durationMs;
              }
              if (event.data.backendConversationId) {
                lastMemberBackendConvId = event.data.backendConversationId;
              }
              break;
          }
        }

        const agentMessage: OrgConversationMessage = {
          id: `msg-${Date.now()}-a`,
          sender: targetAgent.name,
          role: 'assistant',
          content: finalSynthesis || accumulatedText,
          timestamp: Date.now(),
          ...(capturedToolMessages.length > 0 ? { toolMessages: capturedToolMessages } : {}),
          durationMs: capturedDurationMs ?? Date.now() - turnStartedAt,
        };

        const finalConversation: OrgConversation = {
          ...interimConversation,
          summary: (finalSynthesis || accumulatedText).slice(0, 80),
          messages: [...updatedMessages, agentMessage],
          backendConversationId: lastMemberBackendConvId,
          timestamp: Date.now(),
        };
        addOrgConversation(finalConversation);
      } catch (err) {
        const errorContent = err instanceof Error ? err.message : String(err);
        const errorMsg: OrgConversationMessage = {
          id: `msg-${Date.now()}-err`,
          sender: targetAgent.name,
          role: 'system',
          content: `Error: ${errorContent}`,
          timestamp: Date.now(),
        };
        addOrgConversation({
          ...interimConversation,
          messages: [...updatedMessages, errorMsg],
          timestamp: Date.now(),
        });
      } finally {
        setExecutingMemberIds((prev) => ({ ...prev, [member.id]: false }));
        setMemberLiveSteps((prev) => ({ ...prev, [member.id]: null }));
        setMemberStreaming((prev) => ({ ...prev, [member.id]: '' }));
        setMemberLiveTools((prev) => ({ ...prev, [member.id]: [] }));
        updateNodeStatus(member.id, 'recently_finished');
        setTimeout(() => updateNodeStatus(member.id, 'idle'), 3000);
      }
    },
    [
      executingMemberIds,
      getMemberConversation,
      t,
      updateNodeStatus,
      addOrgConversation,
      firstAvailableConfiguredModel,
      activeWorkspacePath,
      activeProject,
      activeTeam,
      hierarchy.rootCeo.workspacePath,
      activeWorkspacePaths,
      activeDept,
      addDepartment,
      addSubTeam,
      addOrgProject,
      addTeamMember,
    ]
  );

  // Synchronize inputPrompt with per-thread draft
  const activeThreadId = activeConversation?.id;
  useEffect(() => {
    if (activeThreadId) {
      setInputPrompt(draftsByThreadId[activeThreadId] ?? '');
    }
  }, [activeThreadId]);

  const handleInputChange = (val: string) => {
    setInputPrompt(val);
    if (activeThreadId) {
      setDraftsByThreadId((prev) => ({ ...prev, [activeThreadId]: val }));
    }
  };

  const handleOpenWorkspaceFolder = useCallback(async () => {
    if (!activeWorkspacePath) {
      setIsMasterModalOpen(true);
      return;
    }
    try {
      await ipcBridge.shell.openFolderWith.invoke({ folder_path: activeWorkspacePath, tool: 'explorer' });
    } catch (err) {
      console.warn('[OrgChatView] Failed to open workspace folder:', err);
      Message.error(t('team.organization.openFolderFailed', { defaultValue: 'Could not open the working folder' }));
    }
  }, [activeWorkspacePath, t]);

  const handleClearWorkspaceFolder = useCallback(
    (e: React.MouseEvent | React.KeyboardEvent) => {
      e.stopPropagation();
      updateRootCeo({ workspacePath: null });
      Message.info(t('team.organization.workspaceUnbound', { defaultValue: 'Organization workspace unbound' }));
    },
    [updateRootCeo, t]
  );

  const handleSelectCreatedEntity = useCallback(
    (ref: OrgCreatedEntityRef) => {
      if (ref.type === 'department') {
        setSelectedDepartment(ref.id);
        setSelectedTeam(null);
        setSelectedProject(null);
      } else if (ref.type === 'project') {
        setSelectedProject(ref.id);
      } else if (ref.type === 'team') {
        if (ref.departmentId) setSelectedDepartment(ref.departmentId);
        setSelectedTeam(ref.id);
        setSelectedProject(null);
      } else if (ref.departmentId) {
        // Member refs carry their team id in departmentId.
        setSelectedTeam(ref.departmentId);
      }
      setOrgViewMode('canvas');
      void navigate('/organization');
    },
    [navigate, setOrgViewMode, setSelectedDepartment, setSelectedProject, setSelectedTeam]
  );

  const handleSelectAgentModel = useCallback(
    async (newModel: OrgAgentModelConfig) => {
      updateAgentModel(currentTargetAgent.id, newModel);
      if (activeProject) {
        void upsertOrgProject({ ...activeProject, model: newModel });
      }

      // If active conversation has an established backend session, apply or reset it
      if (activeConversation?.backendConversationId) {
        let applied = false;
        try {
          const modelPayload = {
            id: newModel.providerId || 'default',
            use_model: newModel.modelId,
          };
          const ok = await ipcBridge.conversation.update.invoke({
            id: activeConversation.backendConversationId,
            updates: { model: modelPayload as any },
          });
          applied = Boolean(ok);
        } catch {
          applied = false;
        }

        if (applied) {
          Message.info(
            t('team.organization.modelUpdatedApplied', {
              defaultValue: 'Model updated for current session',
            })
          );
        } else {
          // Clear backendConversationId so next message creates a fresh conversation session with the new model
          addOrgConversation({
            ...activeConversation,
            backendConversationId: undefined,
          });
          Message.info(
            t('team.organization.modelUpdatedSessionReset', {
              defaultValue: 'Model updated; cleared session. Next message will start a new session with the new model',
            })
          );
        }
      } else {
        Message.success(
          t('team.organization.modelSet', {
            defaultValue: 'Model set to {{model}} for {{agent}}',
            model: newModel.modelName || newModel.modelId,
            agent: currentTargetAgent.name,
          })
        );
      }
    },
    [currentTargetAgent.id, currentTargetAgent.name, updateAgentModel, activeConversation, addOrgConversation, t]
  );

  const messages = useMemo<OrgConversationMessage[]>(() => {
    return activeConversation?.messages ?? [];
  }, [activeConversation]);

  // Auto-scroll to bottom when messages update or during execution
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages.length, liveStepText, isExecuting, streamingContent]);

  const stopExecution = useCallback(async () => {
    // Cancel the underlying ACP conversation(s)
    if (cancelRef.current) {
      await cancelRef.current();
      cancelRef.current = null;
    }
    abortControllerRef.current?.abort();
    setIsExecuting(false);
    setLiveStepText(null);
    setStreamingContent('');
    updateNodeStatus(currentTargetAgent.id, 'recently_finished');
    setTimeout(() => updateNodeStatus(currentTargetAgent.id, 'idle'), 3000);
  }, [currentTargetAgent.id, updateNodeStatus]);

  const retryExecution = useCallback(async () => {
    if (!activeConversation || !errorState) return;
    setErrorState(null);
    // Find the last user message and re-execute with it (no duplicate)
    const lastUserMsg = [...activeConversation.messages].toReversed().find((m) => m.role === 'user');
    if (lastUserMsg) {
      // Remove the error message from the conversation first
      const messagesWithoutError = activeConversation.messages.filter((m) => m.id !== errorState.threadId);
      // Update conversation with messages minus error
      addOrgConversation({
        ...activeConversation,
        messages: messagesWithoutError,
      });
      // Execute with the existing user message
      await executeTurn(lastUserMsg.content, lastUserMsg);
    }
  }, [activeConversation, errorState]);

  // Core execution logic that can reuse an existing user message (for retry)
  const executeTurn = useCallback(
    async (prompt: string, existingUserMessage?: OrgConversationMessage) => {
      if (isExecuting) return;
      const turnStartedAt = Date.now();
      setIsExecuting(true);
      setStreamingContent('');
      setLiveToolMessages([]);
      setErrorState(null);
      abortControllerRef.current = new AbortController();
      setDraftsByThreadId((prev) => {
        const next = { ...prev };
        if (activeThreadId) delete next[activeThreadId];
        return next;
      });

      // Step 1b: auto-title from first user message (first 40 chars, trimmed)
      const isNewChatTitle =
        !activeConversation?.title ||
        activeConversation.title === t('team.organization.newChat', { defaultValue: 'New chat' });
      const autoTitle = isNewChatTitle ? computeAutoTitle(prompt, activeConversation?.title) : undefined;

      const isCeoDirective = isCeoChat;

      const resolvedModel =
        currentAgentModel && currentAgentModel.modelId !== 'claude-3-7-sonnet'
          ? currentAgentModel
          : currentTargetAgent.model?.modelId !== 'claude-3-7-sonnet'
            ? currentTargetAgent.model
            : firstAvailableConfiguredModel;

      const targetAgent: OrgAgentMember = {
        ...currentTargetAgent,
        model: resolvedModel || currentTargetAgent.model,
        assistant_backend:
          currentTargetAgent.assistant_backend === 'acp' &&
          (!resolvedModel || resolvedModel.modelId !== 'claude-3-7-sonnet')
            ? 'aionrs'
            : currentTargetAgent.assistant_backend || 'aionrs',
      };
      const activeWorkspace =
        activeWorkspacePath ||
        activeProject?.workspacePath ||
        activeProject?.path ||
        activeTeam?.workspacePath ||
        targetAgent.workspacePath ||
        hierarchy.rootCeo.workspacePath ||
        'workspace';

      const systemContext = isCeoDirective
        ? ''
        : buildAgentSystemContext({
            agent: targetAgent,
            projectName: activeProject?.name,
            projectGoal: activeProject?.goal || activeProject?.description,
            workspacePath: activeWorkspace,
            workspacePaths: activeWorkspacePaths,
            departmentName: activeDept?.name,
            roleLabel: targetAgent.title || targetAgent.role,
          });

      setLiveStepText(
        isCeoDirective
          ? t('team.organization.evaluatingDirective', {
              defaultValue: 'Evaluating directive at Global Executive HQ...',
            })
          : t('team.organization.communicatingWithAgent', {
              defaultValue: 'Communicating with {{agent}} [Model: {{model}}]...',
              agent: targetAgent.name,
              model: currentAgentModel?.modelName || currentAgentModel?.modelId || 'standard',
            })
      );
      updateNodeStatus(targetAgent.id, 'working');

      let promptToSend = prompt;
      if (lastAskUserPayloadRef.current) {
        const askPayload = lastAskUserPayloadRef.current;
        lastAskUserPayloadRef.current = null;
        setActiveAskLineup(null);
        const res = handleUserAnswerAsk(askPayload, promptToSend);
        promptToSend = res.answer;
      }

      // Use existing user message or create new one
      const userMessage = existingUserMessage ?? {
        id: `msg-${Date.now()}-u`,
        sender: 'User',
        role: 'user',
        content: promptToSend,
        timestamp: Date.now(),
      };

      const targetConvId =
        activeConversation?.id ??
        (activeProject
          ? `conv-proj-${activeProject.id}-${Date.now()}`
          : activeTeam
            ? `conv-team-${activeTeam.id}-${Date.now()}`
            : activeTargetAgent
              ? `conv-direct-${targetAgent.id}-${Date.now()}`
              : `conv-ceo-${Date.now()}`);
      const initialConvTitle =
        // Step 1b: auto-title from first user message
        autoTitle ??
        activeConversation?.title ??
        (activeProject
          ? `${activeProject.name} - Chat`
          : activeTeam
            ? `${activeTeam.name} - Chat`
            : activeTargetAgent
              ? `Chat with ${targetAgent.name}`
              : `Directive: ${prompt.slice(0, 36)}...`);

      // Optimistically update conversation with user message
      const existingMessages = activeConversation?.messages ?? [];
      // Filter out any existing error messages
      const cleanMessages = existingMessages.filter((m) => m.role !== 'system' || !m.content.includes('Halted:'));
      const interimConversation: OrgConversation = {
        id: targetConvId,
        title: initialConvTitle,
        type:
          activeProject || activeTeam
            ? 'team_execution'
            : activeTargetAgent
              ? 'agent_direct'
              : activeConversation?.type || 'ceo_directive',
        sourceNodeId: activeConversation?.sourceNodeId || activeTeam?.id || activeDept?.id || 'root-ceo',
        targetNodeId: activeConversation?.targetNodeId || activeTeam?.id || activeDept?.id || 'root-ceo',
        projectId: activeProject?.id,
        teamId: activeConversation?.teamId || activeTeam?.id || activeProject?.teamIds?.[0],
        targetAgentId: targetAgent.id,
        targetRole: targetAgent.role,
        targetAgentName: targetAgent.name,
        targetAgentModel: targetAgent.model,
        backendConversationId: activeConversation?.backendConversationId,
        timestamp: Date.now(),
        summary: prompt,
        messages: [...cleanMessages, userMessage],
      };
      addOrgConversation(interimConversation);
      setSelectedConversationId(targetConvId);

      try {
        const abortController = new AbortController();
        abortControllerRef.current = abortController;

        let accumulatedText = '';
        let finalSynthesis = '';
        let capturedToolMessages: ToolMessage[] = [];
        let capturedDurationMs: number | undefined;
        let createdEntitiesMsg: OrgConversationMessage | null = null;
        let lastBackendConvId: string | undefined = activeConversation?.backendConversationId;

        // Unified execution: CEO, project head, team lead and member all go
        // through runAgentTurn with the active thread's target.
        const { events, cancel } = runAgentTurn({
          hierarchy,
          projects,
          threadId: targetConvId,
          target: activeChatTarget,
          userText: promptToSend,
          agent: targetAgent,
          workspacePath: activeWorkspace,
          systemContext,
          conversation: interimConversation,
          isCeo: isCeoDirective,
          onNodeStatusUpdate: updateNodeStatus,
          signal: abortController.signal,
        });

        // Store cancel function for Stop button
        cancelRef.current = cancel;

        for await (const event of events) {
          touchNodeActivity?.(targetAgent.id);
          switch (event.type) {
            case 'step':
              if (event.data.step) {
                setLiveStepText(`${event.data.step.fromName} -> ${event.data.step.toName}: ${event.data.step.message}`);
              }
              break;
            case 'tool-activity':
              if (event.data.toolMessages) {
                capturedToolMessages = event.data.toolMessages;
                setLiveToolMessages(event.data.toolMessages);
              }
              break;
            case 'text-delta':
              if (event.data.text) {
                accumulatedText += event.data.text;
                setStreamingContent(accumulatedText);
              }
              break;
            case 'created-entities':
              if (event.data.createdEntities) {
                const { departments, teams, projects: createdProjects, members } = event.data.createdEntities;
                // Apply to store
                if (departments?.length) {
                  for (const dept of departments) await addDepartment(dept);
                }
                if (teams?.length) {
                  for (const { departmentId, team } of teams) addSubTeam(departmentId, team);
                }
                if (createdProjects?.length) {
                  for (const proj of createdProjects) await addOrgProject(proj);
                }
                if (members?.length) {
                  for (const { teamId, member } of members) addTeamMember(teamId, member);
                }

                // Create "Created:" card message
                const createdParts: string[] = [];
                if (departments?.length)
                  createdParts.push(
                    `${departments.length} department(s): ${departments.map((d) => d.name).join(', ')}`
                  );
                if (teams?.length)
                  createdParts.push(`${teams.length} team(s): ${teams.map((t) => t.team.name).join(', ')}`);
                if (createdProjects?.length)
                  createdParts.push(
                    `${createdProjects.length} project(s): ${createdProjects.map((p) => p.name).join(', ')}`
                  );
                if (members?.length)
                  createdParts.push(`${members.length} member(s): ${members.map((m) => m.member.name).join(', ')}`);

                if (createdParts.length > 0) {
                  const entityRefs: import('@/types/organization').OrgCreatedEntityRef[] = [];
                  if (departments?.length) {
                    departments.forEach((d) =>
                      entityRefs.push({ type: 'department', id: d.id, name: d.name, departmentId: d.id })
                    );
                  }
                  if (teams?.length) {
                    teams.forEach((t) =>
                      entityRefs.push({
                        type: 'team',
                        id: t.team.id,
                        name: t.team.name,
                        departmentId: t.departmentId,
                      })
                    );
                  }
                  if (createdProjects?.length) {
                    createdProjects.forEach((p) =>
                      entityRefs.push({ type: 'project', id: p.id, name: p.name, departmentId: p.departmentId })
                    );
                  }
                  if (members?.length) {
                    members.forEach((m) =>
                      entityRefs.push({
                        type: 'member',
                        id: m.member.id,
                        name: m.member.name,
                        departmentId: m.teamId,
                      })
                    );
                  }

                  createdEntitiesMsg = {
                    id: `msg-${Date.now()}-created`,
                    sender: 'System',
                    role: 'system',
                    content: `${t('team.organization.createdEntities', { defaultValue: 'Created:' })}\n${createdParts.join('\n')}`,
                    timestamp: Date.now(),
                    createdEntities: entityRefs,
                  };
                }
              }
              break;
            case 'error':
              throw new Error(event.data.error || 'Unknown error');
            case 'done':
              finalSynthesis = event.data.finalSynthesis || accumulatedText;
              if (event.data.toolMessages?.length) {
                capturedToolMessages = event.data.toolMessages;
              }
              if (typeof event.data.durationMs === 'number') {
                capturedDurationMs = event.data.durationMs;
              }
              if (event.data.backendConversationId) {
                lastBackendConvId = event.data.backendConversationId;
              }
              break;
          }
        }

        if (abortController.signal.aborted) {
          return;
        }

        const agentMessage: OrgConversationMessage = {
          id: `msg-${Date.now()}-a`,
          sender: targetAgent.name,
          role: 'assistant',
          content: finalSynthesis || accumulatedText,
          timestamp: Date.now(),
          ...(capturedToolMessages.length > 0 ? { toolMessages: capturedToolMessages } : {}),
          durationMs: capturedDurationMs ?? Date.now() - turnStartedAt,
        };

        const finalConversation: OrgConversation = {
          ...interimConversation,
          summary: (finalSynthesis || accumulatedText).slice(0, 80),
          targetNodeId: activeDept?.id || interimConversation.targetNodeId,
          projectId: activeProject?.id,
          teamId: activeConversation?.teamId || activeProject?.teamIds?.[0],
          backendConversationId:
            lastBackendConvId || interimConversation.backendConversationId || activeConversation?.backendConversationId,
          messages: [...cleanMessages, userMessage, ...(createdEntitiesMsg ? [createdEntitiesMsg] : []), agentMessage],
        };
        addOrgConversation(finalConversation);
        Message.success(
          t('team.organization.responseReceived', {
            defaultValue: 'Response received from {{agent}}',
            agent: targetAgent.name,
          })
        );
      } catch (err) {
        if (abortControllerRef.current?.signal.aborted) {
          // User stopped execution, don't show error
          return;
        }
        const errorMsg: OrgConversationMessage = {
          id: `msg-${Date.now()}-err`,
          sender: targetAgent.name,
          role: 'system',
          content: `${t('team.organization.halted', { defaultValue: 'Halted:' })} ${err instanceof Error ? err.message : String(err)}`,
          timestamp: Date.now(),
        };
        addOrgConversation({
          ...interimConversation,
          messages: [...cleanMessages, userMessage, errorMsg],
        });
        setErrorState({ message: err instanceof Error ? err.message : String(err), threadId: targetConvId });
        // No error toast - error shown inline in thread
      } finally {
        setIsExecuting(false);
        setLiveStepText(null);
        setStreamingContent('');
        setLiveToolMessages([]);
        updateNodeStatus(targetAgent.id, 'recently_finished');
        setTimeout(() => updateNodeStatus(targetAgent.id, 'idle'), 3000);
      }
    },
    [
      isExecuting,
      activeConversation,
      activeChatTarget,
      activeTargetAgent,
      activeProject,
      activeTeam,
      activeDept,
      activeWorkspacePath,
      currentTargetAgent,
      currentAgentModel,
      projects,
      hierarchy,
      addDepartment,
      addSubTeam,
      addOrgProject,
      addTeamMember,
      addOrgConversation,
      setSelectedConversationId,
      updateNodeStatus,
      t,
    ]
  );

  const handleSendMessage = useCallback(async () => {
    if (!inputPrompt.trim() || isExecuting) return;
    const prompt = inputPrompt.trim();
    setInputPrompt('');
    await executeTurn(prompt);
  }, [inputPrompt, isExecuting, executeTurn]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSendMessage();
    }
  };

  const handleQuickPrompt = (text: string) => {
    setInputPrompt(text);
  };

  const handleNewConversation = () => {
    if (activeConversation?.type === 'agent_direct' && activeTargetAgent) {
      const newConvId = `conv-direct-${activeTargetAgent.id}-${Date.now()}`;
      addOrgConversation({
        id: newConvId,
        title: `Chat with ${activeTargetAgent.name}`,
        type: 'agent_direct',
        sourceNodeId: activeTeam?.id || activeDept?.id || 'root-ceo',
        targetNodeId: activeTargetAgent.id,
        projectId: activeProject?.id,
        teamId: activeTeam?.id || activeProject?.teamIds?.[0],
        targetAgentId: activeTargetAgent.id,
        targetRole: activeTargetAgent.role,
        targetAgentName: activeTargetAgent.name,
        targetAgentModel: activeTargetAgent.model,
        timestamp: Date.now(),
        summary: '',
        messages: [],
      });
      setSelectedConversationId(newConvId);
      setInputPrompt('');
      setDraftsByThreadId((prev) => {
        const next = { ...prev };
        delete next[newConvId];
        return next;
      });
      return;
    }
    if (activeProject) {
      const newConvId = `conv-proj-${activeProject.id}-${Date.now()}`;
      addOrgConversation({
        id: newConvId,
        title: `${activeProject.name} - Chat`,
        type: 'team_execution',
        sourceNodeId: activeProject.teamIds?.[0] || activeDept?.id || 'root-ceo',
        targetNodeId: activeProject.teamIds?.[0] || activeDept?.id || 'root-ceo',
        projectId: activeProject.id,
        teamId: activeProject.teamIds?.[0],
        timestamp: Date.now(),
        summary: '',
        messages: [],
      });
      setSelectedConversationId(newConvId);
      setInputPrompt('');
      setDraftsByThreadId((prev) => {
        const next = { ...prev };
        delete next[newConvId];
        return next;
      });
      return;
    }
    if (activeTeam) {
      const newConvId = `conv-team-${activeTeam.id}-${Date.now()}`;
      addOrgConversation({
        id: newConvId,
        title: `${activeTeam.name} - Chat`,
        type: 'team_execution',
        sourceNodeId: activeTeam.id,
        targetNodeId: activeTeam.id,
        teamId: activeTeam.id,
        timestamp: Date.now(),
        summary: '',
        messages: [],
      });
      setSelectedConversationId(newConvId);
      setInputPrompt('');
      setDraftsByThreadId((prev) => {
        const next = { ...prev };
        delete next[newConvId];
        return next;
      });
      return;
    }
    // New CEO chat
    const newConvId = `conv-ceo-${Date.now()}`;
    addOrgConversation({
      id: newConvId,
      title: t('team.organization.newCeoChat', { defaultValue: 'New CEO Chat' }),
      type: 'ceo_directive',
      sourceNodeId: 'root-ceo',
      targetNodeId: 'root-ceo',
      timestamp: Date.now(),
      summary: '',
      messages: [],
    });
    setSelectedConversationId(newConvId);
    setInputPrompt('');
    setDraftsByThreadId((prev) => {
      const next = { ...prev };
      delete next[newConvId];
      return next;
    });
  };

  const placeholderText = isCeoChat
    ? t('team.organization.tellRootCeoPlaceholder', { defaultValue: 'Tell your Root CEO what you want done...' })
    : activeProject
      ? `Message ${activeProjectHead?.name ? (/^aion(\s*|-)?cli$/i.test(activeProjectHead.name.trim()) ? 'Shiraj CLI' : activeProjectHead.name) : 'Project Lead'} about ${activeProject.name} (${currentAgentModel?.modelName || currentAgentModel?.modelId || 'Default Model'})...`
      : activeTeam
        ? `Message ${/^aion(\s*|-)?cli$/i.test(activeTeam.teamLeadAgent.name.trim()) ? 'Shiraj CLI' : activeTeam.teamLeadAgent.name} for ${activeTeam.name} (${currentAgentModel?.modelName || currentAgentModel?.modelId || 'Default Model'})...`
        : activeTargetAgent
          ? `Message ${/^aion(\s*|-)?cli$/i.test(activeTargetAgent.name.trim()) ? 'Shiraj CLI' : activeTargetAgent.name} directly (${currentAgentModel?.modelName || currentAgentModel?.modelId || 'Default Model'})...`
          : `Direct Root CEO (${currentAgentModel?.modelName || currentAgentModel?.modelId || 'Default Model'}) - issue strategic directives or manage structure...`;

  const runStatus: 'idle' | 'running' | 'error' = isExecuting ? 'running' : errorState ? 'error' : 'idle';
  const runStatusLabel =
    runStatus === 'running'
      ? t('team.organization.statusRunning', { defaultValue: 'Running' })
      : runStatus === 'error'
        ? t('team.organization.statusError', { defaultValue: 'Error' })
        : t('team.organization.statusIdle', { defaultValue: 'Idle' });

  const isTeamChat = !isCeoChat && Boolean(effectiveTeam) && teamMembers.length > 1;

  if (isTeamChat && effectiveTeam) {
    return (
      <div className={teamChatStyles.workspaceShell}>
        <OrgChatErrorPanel error={openChatError} onDismiss={clearOpenChatError} />

        <OrgTeamChatHeader
          team={effectiveTeam}
          departmentName={activeDept?.name}
          members={teamMembers}
          activeMemberId={currentMember?.id || teamMembers[0].id}
          viewMode={teamViewMode}
          onChangeViewMode={setTeamViewMode}
          onSelectMember={handleSelectMemberTab}
          onOpenFolder={() => void handleOpenWorkspaceFolder()}
          workspacePath={activeWorkspacePath}
          onNewConversation={handleNewConversation}
          onOpenCanvas={() => setOrgViewMode('canvas')}
          onEditMember={(m) => setEditingMember(m)}
        />

        <div className='relative flex flex-1 h-full w-full overflow-hidden min-h-0'>
          {teamViewMode === 'single' || teamMembers.length <= 1 ? (
            <div className='relative flex-1 h-full w-full min-w-0'>
              {hasPrev && (
                <Tooltip
                  content={`${t('team.prevMember', { defaultValue: 'Previous member' })} (Alt+←)`}
                  position='right'
                >
                  <div
                    className='absolute start-8px top-1/2 -translate-y-1/2 h-36px w-36px z-20 flex items-center justify-center cursor-pointer group select-none'
                    style={{ background: 'linear-gradient(90deg, var(--color-bg-1) 40%, transparent)' }}
                    onClick={scrollToPrev}
                  >
                    <div className='w-32px h-32px rounded-full flex items-center justify-center transition-transform duration-150 group-hover:scale-110 bg-[var(--color-bg-3)] border border-[var(--color-border-2)] text-t-primary shadow-sm'>
                      <Left size={18} theme='outline' fill='currentColor' />
                    </div>
                  </div>
                </Tooltip>
              )}

              {teamMembers.map((member) => {
                const isCurrent = member.id === currentMember?.id;
                const isLeader = member.id === effectiveTeam.teamLeadAgent.id;
                const isHr = member.id === effectiveTeam.hrCoordinatorAgent?.id;
                const conv = getMemberConversation(member);

                return (
                  <div
                    key={member.id}
                    className='h-full w-full flex flex-col min-w-0'
                    style={{ display: isCurrent ? 'flex' : 'none' }}
                  >
                    <OrgTeamChatSlot
                      member={member}
                      team={effectiveTeam}
                      departmentName={activeDept?.name}
                      conversation={conv}
                      isLeader={isLeader}
                      isHr={isHr}
                      isFullscreen={true}
                      isExecuting={Boolean(executingMemberIds[member.id])}
                      liveStepText={memberLiveSteps[member.id]}
                      liveToolMessages={memberLiveTools[member.id]}
                      streamingContent={memberStreaming[member.id]}
                      onToggleFullscreen={() => setTeamViewMode('parallel')}
                      onSendMessage={(text) => handleSendMemberMessage(member, text)}
                      onSelectModel={(model) => updateAgentModel(member.id, model)}
                      onSelectCreatedEntity={handleSelectCreatedEntity}
                      onEditTeammate={(m) => setEditingMember(m)}
                      onOpenKnowledge={(m) => setKnowledgeMember(m)}
                    />
                  </div>
                );
              })}

              {hasNext && (
                <Tooltip content={`${t('team.nextMember', { defaultValue: 'Next member' })} (Alt+→)`} position='left'>
                  <div
                    className='absolute end-8px top-1/2 -translate-y-1/2 h-36px w-36px z-20 flex items-center justify-center cursor-pointer group select-none'
                    style={{ background: 'linear-gradient(270deg, var(--color-bg-1) 40%, transparent)' }}
                    onClick={scrollToNext}
                  >
                    <div className='w-32px h-32px rounded-full flex items-center justify-center transition-transform duration-150 group-hover:scale-110 bg-[var(--color-bg-3)] border border-[var(--color-border-2)] text-t-primary shadow-sm'>
                      <Right size={18} theme='outline' fill='currentColor' />
                    </div>
                  </div>
                </Tooltip>
              )}
            </div>
          ) : (
            <div className='relative flex-1 h-full w-full min-w-0 overflow-hidden'>
              {canScrollParallelLeft && (
                <Tooltip content={`${t('team.scrollLeft', { defaultValue: 'Scroll left' })} (Alt+←)`} position='right'>
                  <div
                    className='absolute start-8px top-1/2 -translate-y-1/2 h-36px w-36px z-20 flex items-center justify-center cursor-pointer group select-none pointer-events-auto'
                    style={{ background: 'linear-gradient(90deg, var(--color-bg-1) 35%, transparent)' }}
                    onClick={() => scrollParallel('left')}
                  >
                    <div className='w-32px h-32px rounded-full flex items-center justify-center transition-transform duration-150 group-hover:scale-110 bg-[var(--color-bg-3)] border border-[var(--color-border-2)] text-t-primary shadow-md'>
                      <Left size={18} theme='outline' fill='currentColor' />
                    </div>
                  </div>
                </Tooltip>
              )}

              <div
                ref={teamScrollContainerRef}
                className={classNames(
                  teamChatStyles.columns,
                  teamChatStyles.scrollSurface,
                  'flex h-full w-full overflow-x-auto overflow-y-hidden'
                )}
                style={{ scrollSnapType: 'x proximity' }}
              >
                {teamMembers.map((member, index) => {
                  const isLeader = member.id === effectiveTeam.teamLeadAgent.id;
                  const isHr = member.id === effectiveTeam.hrCoordinatorAgent?.id;
                  const isLast = index === teamMembers.length - 1;
                  const conv = getMemberConversation(member);

                  return (
                    <div
                      key={member.id}
                      ref={(el) => {
                        memberSlotRefs.current[member.id] = el;
                      }}
                      data-slot-id={member.id}
                      className={classNames(teamChatStyles.column, 'relative h-full flex flex-col', {
                        'border-r border-[var(--color-border-2)]': !isLast,
                      })}
                      style={{
                        flex: '1 1 380px',
                        minWidth: teamMembers.length <= 2 ? '300px' : '380px',
                        scrollSnapAlign: 'start',
                      }}
                    >
                      <OrgTeamChatSlot
                        member={member}
                        team={effectiveTeam}
                        departmentName={activeDept?.name}
                        conversation={conv}
                        isLeader={isLeader}
                        isHr={isHr}
                        isFullscreen={false}
                        isExecuting={Boolean(executingMemberIds[member.id])}
                        liveStepText={memberLiveSteps[member.id]}
                        liveToolMessages={memberLiveTools[member.id]}
                        streamingContent={memberStreaming[member.id]}
                        onToggleFullscreen={() => {
                          setActiveMemberId(member.id);
                          setTeamViewMode('single');
                        }}
                        onSendMessage={(text) => handleSendMemberMessage(member, text)}
                        onSelectModel={(model) => updateAgentModel(member.id, model)}
                        onSelectCreatedEntity={handleSelectCreatedEntity}
                        onEditTeammate={(m) => setEditingMember(m)}
                        onOpenKnowledge={(m) => setKnowledgeMember(m)}
                      />
                    </div>
                  );
                })}
              </div>

              {canScrollParallelRight && (
                <Tooltip content={`${t('team.scrollRight', { defaultValue: 'Scroll right' })} (Alt+→)`} position='left'>
                  <div
                    className='absolute end-8px top-1/2 -translate-y-1/2 h-36px w-36px z-20 flex items-center justify-center cursor-pointer group select-none pointer-events-auto'
                    style={{ background: 'linear-gradient(270deg, var(--color-bg-1) 35%, transparent)' }}
                    onClick={() => scrollParallel('right')}
                  >
                    <div className='w-32px h-32px rounded-full flex items-center justify-center transition-transform duration-150 group-hover:scale-110 bg-[var(--color-bg-3)] border border-[var(--color-border-2)] text-t-primary shadow-md'>
                      <Right size={18} theme='outline' fill='currentColor' />
                    </div>
                  </div>
                </Tooltip>
              )}
            </div>
          )}
        </div>

        <OrgMasterFolderModal visible={isMasterModalOpen} onClose={() => setIsMasterModalOpen(false)} />

        {editingMember && (
          <OrgEntityEditModal
            visible={Boolean(editingMember)}
            entity='member'
            data={editingMember}
            context={{
              departmentId: activeDept?.id,
              teamId: activeTeam?.id || effectiveTeam?.id,
              projectId: activeProject?.id,
            }}
            onClose={() => setEditingMember(null)}
            onSave={handleSaveMember}
          />
        )}

        {knowledgeMember && (
          <MemberKnowledgePanel
            memberKey={`org:${knowledgeMember.id}`}
            memberName={knowledgeMember.name}
            visible={Boolean(knowledgeMember)}
            onClose={() => setKnowledgeMember(null)}
          />
        )}
      </div>
    );
  }

  return (
    <div className='flex flex-col h-full w-full bg-[var(--color-bg-1)] overflow-hidden select-text'>
      {/* Header */}
      <div className='h-54px px-20px border-b border-[var(--color-border-2)] bg-[var(--color-bg-2)] flex items-center justify-between shrink-0 select-none'>
        <div className='flex items-center gap-12px min-w-0'>
          <span className='size-34px rounded-10px bg-amber-500/15 text-amber-300 flex items-center justify-center text-18px shadow-sm shrink-0'>
            {isCeoChat ? '👑' : <Robot size={18} theme='outline' className='text-primary' />}
          </span>
          <div className='flex flex-col min-w-0 gap-2px'>
            <div className='flex items-center gap-8px min-w-0'>
              <span className='font-bold text-14px text-t-primary truncate' title={currentTargetAgent.name}>
                {currentTargetAgent.name}
              </span>
              <span className='text-12px text-t-secondary px-6px py-0.5px rounded-full bg-fill-2 border border-[var(--color-border-2)] truncate'>
                {currentTargetAgent.title || currentTargetAgent.role}
              </span>
              <OrgModelSelector
                currentModel={currentAgentModel}
                onSelectModel={handleSelectAgentModel}
                disabled={isExecuting}
              />
              {!isCeoChat && (
                <>
                  <Tooltip content={t('team.knowledgeRepos.chipLabel', { defaultValue: 'Knowledge & Documents' })}>
                    <Button
                      type='text'
                      size='mini'
                      icon={<BookOne size={13} theme='outline' />}
                      onClick={() => setKnowledgeMember(currentTargetAgent)}
                      aria-label='Knowledge & Documents'
                      className='!px-4px !h-24px text-t-secondary hover:text-primary'
                    />
                  </Tooltip>
                  <Tooltip content={t('team.organization.editTeammate', { defaultValue: 'Edit teammate & knowledge' })}>
                    <Button
                      type='text'
                      size='mini'
                      icon={<Edit size={13} theme='outline' />}
                      onClick={() => setEditingMember(currentTargetAgent)}
                      aria-label='Edit teammate'
                      className='!px-4px !h-24px text-t-secondary hover:text-primary'
                    />
                  </Tooltip>
                </>
              )}
              <span
                className='flex items-center gap-4px text-12px font-mono shrink-0'
                aria-label={`${t('team.organization.status', { defaultValue: 'Status' })}: ${runStatusLabel}`}
              >
                <span
                  className={classNames('size-6px rounded-full', {
                    'bg-emerald-500': runStatus === 'idle',
                    'bg-emerald-400 animate-pulse': runStatus === 'running',
                    'bg-red-400': runStatus === 'error',
                  })}
                />
                <span
                  className={classNames({
                    'text-t-tertiary': runStatus === 'idle',
                    'text-emerald-400': runStatus === 'running',
                    'text-red-400': runStatus === 'error',
                  })}
                >
                  {runStatusLabel}
                </span>
              </span>
            </div>
            <div
              role='button'
              tabIndex={0}
              onClick={() => void handleOpenWorkspaceFolder()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  void handleOpenWorkspaceFolder();
                }
              }}
              aria-label={
                activeWorkspacePath
                  ? t('team.organization.openFolder', { defaultValue: 'Open working folder' })
                  : t('team.organization.bindFolderClick', { defaultValue: 'Click to bind Organization Folder' })
              }
              className='flex items-center gap-4px text-12px font-mono text-t-tertiary hover:text-primary transition-colors cursor-pointer truncate max-w-420px group'
              title={activeWorkspacePath || t('team.organization.bindFolderClick', { defaultValue: 'Bind folder' })}
            >
              <FolderClose
                size={12}
                theme='outline'
                className={classNames('shrink-0', activeWorkspacePath ? 'text-amber-400' : 'text-t-tertiary')}
              />
              <span className='truncate'>
                {activeWorkspacePath ||
                  t('team.organization.bindFolderClick', { defaultValue: 'Click to bind Organization Folder' })}
              </span>
              {activeWorkspacePath && (
                <span
                  role='button'
                  tabIndex={0}
                  aria-label={t('team.organization.unbindFolder', { defaultValue: 'Unbind folder' })}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleClearWorkspaceFolder(e);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleClearWorkspaceFolder(e);
                    }
                  }}
                  className='opacity-0 group-hover:opacity-100 hover:text-red-400 transition-opacity ml-2px flex items-center'
                  title={t('team.organization.unbindFolder', { defaultValue: 'Unbind folder' })}
                >
                  <Close size={10} theme='outline' />
                </span>
              )}
            </div>
          </div>
        </div>

        <div className='flex items-center gap-8px shrink-0'>
          <Dropdown
            trigger='click'
            position='br'
            droplist={
              <Menu>
                <Menu.Item key='new-ceo-chat' onClick={handleNewConversation}>
                  {t('team.organization.newCeoChat', { defaultValue: 'New CEO Chat' })}
                </Menu.Item>
                {activeProject && (
                  <Menu.Item
                    key='new-project-chat'
                    onClick={() => {
                      const newConvId = `conv-proj-${activeProject!.id}-${Date.now()}`;
                      addOrgConversation({
                        id: newConvId,
                        title: `${activeProject!.name} - Chat`,
                        type: 'team_execution',
                        sourceNodeId: activeProject!.teamIds?.[0] || activeDept?.id || 'root-ceo',
                        targetNodeId: activeProject!.teamIds?.[0] || activeDept?.id || 'root-ceo',
                        projectId: activeProject!.id,
                        teamId: activeProject!.teamIds?.[0],
                        timestamp: Date.now(),
                        summary: '',
                        messages: [],
                      });
                      setSelectedConversationId(newConvId);
                      setInputPrompt('');
                    }}
                  >
                    {t('team.organization.newProjectChat', { defaultValue: 'New Project Chat' })}
                  </Menu.Item>
                )}
                {activeTeam && (
                  <Menu.Item
                    key='new-team-chat'
                    onClick={() => {
                      const newConvId = `conv-team-${activeTeam!.id}-${Date.now()}`;
                      addOrgConversation({
                        id: newConvId,
                        title: `${activeTeam!.name} - Chat`,
                        type: 'team_execution',
                        sourceNodeId: activeTeam!.id,
                        targetNodeId: activeTeam!.id,
                        teamId: activeTeam!.id,
                        timestamp: Date.now(),
                        summary: '',
                        messages: [],
                      });
                      setSelectedConversationId(newConvId);
                      setInputPrompt('');
                    }}
                  >
                    {t('team.organization.newTeamChat', { defaultValue: 'New Team Chat' })}
                  </Menu.Item>
                )}
                {activeTargetAgent && (
                  <Menu.Item
                    key='new-direct-chat'
                    onClick={() => {
                      const newConvId = `conv-direct-${currentTargetAgent.id}-${Date.now()}`;
                      addOrgConversation({
                        id: newConvId,
                        title: t('team.organization.newDirectChat', {
                          defaultValue: 'Chat with {{name}}',
                          name: currentTargetAgent.name,
                        }),
                        type: 'agent_direct',
                        sourceNodeId: 'root-ceo',
                        targetNodeId: currentTargetAgent.id,
                        targetAgentId: currentTargetAgent.id,
                        timestamp: Date.now(),
                        summary: '',
                        messages: [],
                      });
                      setSelectedConversationId(newConvId);
                      setInputPrompt('');
                    }}
                  >
                    {t('team.organization.newMessage', { defaultValue: 'New Message' })}
                  </Menu.Item>
                )}
              </Menu>
            }
          >
            <Button
              size='small'
              type='secondary'
              icon={<Plus size={13} theme='outline' />}
              onClick={handleNewConversation}
              className='!rounded-8px !text-12px'
            >
              {activeProject
                ? t('team.organization.newProjectChat', { defaultValue: 'New Project Chat' })
                : activeTeam
                  ? t('team.organization.newTeamChat', { defaultValue: 'New Team Chat' })
                  : activeTargetAgent
                    ? t('team.organization.newMessage', { defaultValue: 'New Message' })
                    : t('team.organization.newCeoChat', { defaultValue: 'New CEO Chat' })}
            </Button>
          </Dropdown>

          <Popover
            trigger='click'
            position='br'
            title={
              <div className='font-semibold text-13px text-t-primary'>
                {t('team.organization.autoApprovePermissionsTitle', {
                  defaultValue: 'Auto-approve agent tool permissions',
                })}
              </div>
            }
            content={
              <div className='flex flex-col gap-12px max-w-320px p-4px'>
                <div className='text-12px text-t-secondary leading-snug'>
                  {t('team.organization.autoApprovePermissionsHelp', {
                    defaultValue:
                      'When on, agent tool requests (including shell commands) are allowed without asking. Folder and shell guards still apply.',
                  })}
                </div>
                <Radio.Group
                  direction='vertical'
                  value={autoApprovePermissions}
                  onChange={(val: string) => setAutoApprovePermissions(val as AutoApprovePermissionsMode)}
                  className='flex flex-col gap-8px'
                >
                  <Radio value='off'>
                    <div className='flex flex-col'>
                      <span className='text-12px font-medium text-t-primary'>
                        {t('team.organization.autoApproveModeOff', { defaultValue: 'Off' })}
                      </span>
                      <span className='text-11px text-t-tertiary'>
                        {t('team.organization.autoApproveModeOffDesc', {
                          defaultValue: 'Ask for confirmation on all agent tool requests',
                        })}
                      </span>
                    </div>
                  </Radio>
                  <Radio value='read_only'>
                    <div className='flex flex-col'>
                      <span className='text-12px font-medium text-t-primary'>
                        {t('team.organization.autoApproveModeReadOnly', {
                          defaultValue: 'Read-only tools only',
                        })}
                      </span>
                      <span className='text-11px text-t-tertiary'>
                        {t('team.organization.autoApproveModeReadOnlyDesc', {
                          defaultValue: 'Auto-approve scan_folder, list_org, get_status, list_project_tasks',
                        })}
                      </span>
                    </div>
                  </Radio>
                  <Radio value='all'>
                    <div className='flex flex-col'>
                      <span className='text-12px font-medium text-t-primary'>
                        {t('team.organization.autoApproveModeAll', { defaultValue: 'All tools' })}
                      </span>
                      <span className='text-11px text-t-tertiary'>
                        {t('team.organization.autoApproveModeAllDesc', {
                          defaultValue: 'Auto-approve all tool and shell requests',
                        })}
                      </span>
                    </div>
                  </Radio>
                </Radio.Group>
              </div>
            }
          >
            <Button
              size='small'
              type={autoApprovePermissions !== 'off' ? 'primary' : 'secondary'}
              icon={<Setting size={13} theme='outline' />}
              className='!rounded-8px !text-12px'
              title={t('team.organization.autoApprovePermissionsTitle', {
                defaultValue: 'Auto-approve agent tool permissions',
              })}
              aria-label={t('team.organization.autoApprovePermissionsTitle', {
                defaultValue: 'Auto-approve agent tool permissions',
              })}
            >
              {autoApprovePermissions === 'all'
                ? '⚡ Auto-approve: All'
                : autoApprovePermissions === 'read_only'
                  ? '👁️ Auto-approve: Read-only'
                  : 'Permissions'}
            </Button>
          </Popover>

          <Button
            size='small'
            type='primary'
            icon={<NetworkTree size={14} theme='outline' />}
            onClick={() => setOrgViewMode('canvas')}
            className='!rounded-8px !text-12px'
          >
            🗺️ 2D Canvas
          </Button>
        </div>
      </div>

      {/* Inline open-chat error (set when the sidebar cannot resolve a target) */}
      <OrgChatErrorPanel error={openChatError} onDismiss={clearOpenChatError} />

      {/* Message timeline */}
      <div ref={scrollRef} className='flex-1 overflow-y-auto p-24px flex flex-col gap-18px min-h-0'>
        {messages.length === 0 ? (
          <div className='my-auto flex flex-col items-center justify-center max-w-560px mx-auto text-center gap-16px select-none py-32px'>
            <span className='size-64px rounded-20px bg-gradient-to-tr from-amber-500/20 via-primary/15 to-emerald-500/20 flex items-center justify-center text-32px shadow-md border border-amber-500/30'>
              {activeProject ? (
                <FolderClose size={32} theme='outline' className='text-amber-400' />
              ) : activeTeam ? (
                <Peoples size={32} theme='outline' className='text-primary' />
              ) : activeTargetAgent ? (
                <Robot size={32} theme='outline' className='text-primary' />
              ) : (
                '👑'
              )}
            </span>
            <div className='flex flex-col gap-6px'>
              <h2 className='text-18px font-bold text-t-primary m-0'>
                {activeProject
                  ? t('team.organization.projectWorkspace', {
                      defaultValue: 'Project Workspace: {{name}}',
                      name: activeProject.name,
                    })
                  : activeTeam
                    ? t('team.organization.teamWorkspace', {
                        defaultValue: 'Team Workspace: {{name}}',
                        name: activeTeam.name,
                      })
                    : activeTargetAgent
                      ? t('team.organization.directLine', {
                          defaultValue: 'Direct Line: {{name}}',
                          name: activeTargetAgent.name,
                        })
                      : t('team.organization.globalExecutiveCommand', { defaultValue: 'Global Executive Command' })}
              </h2>
              <p className='text-13px text-t-secondary m-0 leading-relaxed'>
                {activeProject ? (
                  <>
                    {t('team.organization.conversingWithProjectLead', {
                      defaultValue:
                        'Conversing with <strong>{{lead}}</strong> in project workspace <code>{{workspace}}</code>. Interact directly with code, tasks, and project deliverables.',
                      lead: activeProjectHead?.name || 'Project Lead',
                      workspace: activeWorkspacePath || 'bound workspace',
                    })}
                  </>
                ) : activeTeam ? (
                  <>
                    {t('team.organization.conversingWithTeamLead', {
                      defaultValue:
                        'Conversing with <strong>{{lead}}</strong> for team <strong>{{team}}</strong>. Powered by assigned AI Model: <code>{{model}}</code>.',
                      lead: activeTeam.teamLeadAgent.name,
                      team: activeTeam.name,
                      model: currentAgentModel?.modelName || currentAgentModel?.modelId || 'Default Model',
                    })}
                  </>
                ) : activeTargetAgent ? (
                  <>
                    {t('team.organization.conversingWithAgent', {
                      defaultValue:
                        'Conversing directly with <strong>{{name}}</strong> ({{role}}). Powered by assigned AI Model: <code>{{model}}</code>.',
                      name: activeTargetAgent.name,
                      role: activeTargetAgent.title || activeTargetAgent.role,
                      model: currentAgentModel?.modelName || currentAgentModel?.modelId || 'Default Model',
                    })}
                  </>
                ) : (
                  <>
                    {t('team.organization.conversingWithRootCeo', {
                      defaultValue:
                        'You are directly conversing with the <strong>Root Organization CEO</strong>. Issue top-level mandates, direct organizational structuring (such as creating departments, teams, projects, or hiring specialists).',
                    })}
                  </>
                )}
              </p>
            </div>

            <div className='flex flex-col gap-8px w-full mt-8px'>
              <span className='text-11px font-mono text-t-tertiary uppercase tracking-wider'>
                {t('team.organization.suggestedTopics', { defaultValue: 'Suggested Topics' })}
              </span>
              <div className='flex flex-col gap-6px'>
                {(activeProject
                  ? [
                      t('team.organization.suggestReviewProject', {
                        defaultValue: 'Review the project files and architecture',
                      }),
                      t('team.organization.suggestProjectDeliverables', {
                        defaultValue: 'What are the key deliverables and status for this project?',
                      }),
                      t('team.organization.suggestImplementFeature', {
                        defaultValue: 'Help me implement the next feature for this project',
                      }),
                    ]
                  : activeTeam
                    ? [
                        t('team.organization.suggestTeamPriorities', {
                          defaultValue: 'What are your active priorities and task status?',
                        }),
                        t('team.organization.suggestTeamDeliverables', {
                          defaultValue: 'Review our team deliverables and suggest improvements',
                        }),
                        t('team.organization.suggestSprintBreakdown', {
                          defaultValue: 'Prepare a sprint breakdown for our assigned tasks',
                        }),
                      ]
                    : activeTargetAgent
                      ? [
                          t('team.organization.suggestAgentPriorities', {
                            defaultValue: 'What are your active priorities and task status?',
                          }),
                          t('team.organization.suggestAgentDeliverables', {
                            defaultValue: 'Review our workspace deliverables and suggest improvements',
                          }),
                          t('team.organization.suggestAgentSprint', {
                            defaultValue: 'Prepare a sprint breakdown for our assigned tasks',
                          }),
                        ]
                      : [
                          t('team.organization.suggestCreateDeptEngineering', {
                            defaultValue: 'Create department Engineering',
                          }),
                          t('team.organization.suggestCreateDeptMarketing', {
                            defaultValue: 'Create department Growth Marketing',
                          }),
                          t('team.organization.suggestCreateTeamMobile', {
                            defaultValue: 'Create team Mobile in department Engineering',
                          }),
                          t('team.organization.suggestHireSpecialist', {
                            defaultValue: 'Hire specialist Performance Engineer to team Mobile with model gpt-4o',
                          }),
                          t('team.organization.suggestCreateProject', {
                            defaultValue: 'Create project iOS Redesign under department Engineering',
                          }),
                        ]
                ).map((suggestion) => (
                  <button
                    key={suggestion}
                    type='button'
                    onClick={() => handleQuickPrompt(suggestion)}
                    className='w-full px-14px py-8px rounded-10px bg-fill-2 hover:bg-fill-3 border border-[var(--color-border-2)] text-left text-12px text-t-primary hover:border-primary/40 transition-all cursor-pointer flex items-center justify-between group'
                  >
                    <span>{suggestion}</span>
                    <span className='text-primary opacity-0 group-hover:opacity-100 text-11px font-mono transition-opacity'>
                      Use ›
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              const displayContent = isUser ? stripTaskBreakdownPrompt(msg.content) : msg.content;
              return (
                <div
                  key={msg.id}
                  className={classNames(
                    'flex gap-12px max-w-800px w-full',
                    isUser ? 'ml-auto flex-row-reverse' : 'mr-auto'
                  )}
                >
                  {/* Avatar */}
                  <div
                    className={classNames(
                      'size-32px rounded-full flex items-center justify-center text-14px shrink-0 mt-2px shadow-sm',
                      isUser
                        ? 'bg-message-user text-primary border border-primary/20'
                        : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                    )}
                  >
                    {isUser ? (
                      <User size={16} theme='outline' />
                    ) : activeProject ? (
                      <FolderClose size={16} theme='outline' className='text-amber-400' />
                    ) : activeTeam ? (
                      <Peoples size={16} theme='outline' className='text-primary' />
                    ) : activeTargetAgent ? (
                      <Robot size={16} theme='outline' className='text-primary' />
                    ) : (
                      '👑'
                    )}
                  </div>

                  {/* Bubble */}
                  <div
                    className={classNames(
                      'flex flex-col gap-4px min-w-0 max-w-[85%]',
                      isUser ? 'items-end' : 'items-start'
                    )}
                  >
                    <div className='flex items-center gap-6px text-11px font-mono text-t-tertiary select-none px-2px'>
                      <span className='font-semibold text-t-secondary'>{msg.sender}</span>
                      <span>•</span>
                      <span>
                        {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      <Button
                        type='text'
                        size='mini'
                        icon={<Copy size={11} theme='outline' />}
                        onClick={() => void copyToClipboard(displayContent, msg.id)}
                        aria-label='Copy message'
                        className='!px-2px !h-16px text-t-tertiary hover:text-primary ml-auto'
                      />
                      {copiedId === msg.id && <span className='text-9px text-emerald-400 ml-2px'>Copied</span>}
                    </div>

                    <div
                      className={classNames(
                        'p-14px rounded-14px text-13px leading-relaxed border shadow-sm select-text whitespace-pre-wrap break-words',
                        isUser
                          ? 'bg-message-user border-primary/15 text-t-primary rounded-tr-2px'
                          : msg.role === 'system'
                            ? 'bg-orange-500/10 border-orange-500/30 text-t-primary rounded-tl-2px'
                            : 'bg-[var(--color-bg-2)] border-[var(--color-border-2)] text-t-primary rounded-tl-2px'
                      )}
                    >
                      {isUser ? (
                        displayContent
                      ) : (
                        <OrgMessageContent
                          content={displayContent}
                          toolMessages={msg.toolMessages}
                          durationMs={msg.durationMs}
                        />
                      )}
                      {msg.createdEntities && msg.createdEntities.length > 0 && (
                        <div className='mt-10px flex flex-wrap gap-6px'>
                          {msg.createdEntities.map((ref) => (
                            <button
                              key={`${ref.type}-${ref.id}`}
                              type='button'
                              onClick={() => handleSelectCreatedEntity(ref)}
                              className='inline-flex items-center gap-6px px-8px py-3px rounded-6px bg-primary-light-1 hover:bg-primary-light-2 border border-primary-light-3 text-left text-12px text-t-primary font-medium transition-colors cursor-pointer'
                              aria-label={ref.name}
                            >
                              <span className='text-10px font-mono uppercase opacity-75'>[{ref.type}]</span>
                              <span className='truncate max-w-220px'>{ref.name}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {/* Active structure proposal card */}
            {activeProposal && (
              <div className='flex gap-12px max-w-800px w-full mr-auto'>
                <div className='size-32px rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center justify-center text-14px shrink-0 mt-2px shadow-sm'>
                  👑
                </div>
                <div className='flex flex-col gap-4px min-w-0 max-w-[90%]'>
                  <div className='text-11px font-mono text-t-tertiary px-2px'>
                    Root CEO • Proposed Organization Structure
                  </div>
                  <OrgProposalCard
                    cardData={activeProposal}
                    onApprove={(createdRefs, lineupId) => {
                      setActiveProposal(null);
                      if (activeConversation && (createdRefs.length > 0 || lineupId)) {
                        const approvalText = lineupId
                          ? `User approved the proposal. approved_lineup_id=${lineupId}. Use this id in assign_task.`
                          : 'User approved the proposal.';
                        const entityMsg: OrgConversationMessage = {
                          id: `msg-${Date.now()}-created`,
                          sender: 'System',
                          role: 'system',
                          content: `${t('team.organization.createdEntities', { defaultValue: 'Created:' })}\nApproved and instantiated ${createdRefs.length} organizational entities.\n${approvalText}`,
                          timestamp: Date.now(),
                          createdEntities: createdRefs,
                        };
                        addOrgConversation({
                          ...activeConversation,
                          messages: [...activeConversation.messages, entityMsg],
                        });
                      }
                    }}
                    onReject={() => {
                      setActiveProposal(null);
                      if (activeConversation) {
                        const rejectMsg: OrgConversationMessage = {
                          id: `msg-${Date.now()}-reject`,
                          sender: 'System',
                          role: 'system',
                          content: 'Organization structure proposal rejected by user.',
                          timestamp: Date.now(),
                        };
                        addOrgConversation({
                          ...activeConversation,
                          messages: [...activeConversation.messages, rejectMsg],
                        });
                      }
                    }}
                  />
                </div>
              </div>
            )}

            {/* Active lineup confirmation card */}
            {activeAskLineup && (
              <div className='flex gap-12px max-w-800px w-full mr-auto'>
                <div className='size-32px rounded-full bg-blue-500/20 text-blue-300 border border-blue-500/30 flex items-center justify-center text-14px shrink-0 mt-2px shadow-sm'>
                  👥
                </div>
                <div className='flex flex-col gap-6px p-12px rounded-lg bg-[var(--color-bg-2)] border border-[var(--color-border-2)] text-13px max-w-[90%] shadow-sm'>
                  <div className='text-11px font-mono text-t-tertiary px-2px'>Root CEO • Team Lineup Confirmation</div>
                  <div className='font-medium text-t-primary'>{activeAskLineup.question}</div>
                  <div className='flex flex-wrap gap-8px my-4px'>
                    {Array.isArray(activeAskLineup.suggestedMembers || activeAskLineup.members) &&
                      (
                        (activeAskLineup.suggestedMembers || activeAskLineup.members) as Array<{
                          name?: string;
                          role?: string;
                          assistant?: string;
                        }>
                      ).map((m, idx) => (
                        <div
                          key={idx}
                          className='px-8px py-4px rounded bg-[var(--color-fill-2)] text-12px border border-[var(--color-border-2)] flex items-center gap-4px'
                        >
                          <span className='font-medium'>{m.name || 'Agent'}</span>
                          {(m.role || m.assistant) && (
                            <span className='text-t-tertiary text-11px'>({m.role || m.assistant})</span>
                          )}
                        </div>
                      ))}
                  </div>
                  <div className='flex gap-8px mt-4px'>
                    <Button
                      type='primary'
                      size='small'
                      onClick={() => {
                        const res = handleUserAnswerAsk(activeAskLineup, 'yes');
                        setActiveAskLineup(null);
                        lastAskUserPayloadRef.current = null;
                        void executeTurn(res.answer);
                      }}
                    >
                      {t('common.approve', { defaultValue: 'Approve' })}
                    </Button>
                    <Button
                      size='small'
                      onClick={() => {
                        setActiveAskLineup(null);
                        lastAskUserPayloadRef.current = null;
                        void executeTurn('No, do not recruit this lineup.');
                      }}
                    >
                      {t('common.reject', { defaultValue: 'Reject' })}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* Active permission request card */}
            {activePermission && (
              <div className='flex gap-12px max-w-800px w-full mr-auto'>
                <div className='size-32px rounded-full bg-orange-500/20 text-orange-400 border border-orange-500/30 flex items-center justify-center text-14px shrink-0 mt-2px shadow-sm'>
                  ⚠️
                </div>
                <div className='flex flex-col gap-4px min-w-0 max-w-[90%]'>
                  <div className='text-11px font-mono text-t-tertiary px-2px flex items-center gap-6px'>
                    <span>
                      {activePermission.agentName ? `${activePermission.agentName} • ` : 'Agent • '}
                      {activePermission.toolName ? `${activePermission.toolName} • ` : ''}
                      Permission Request
                    </span>
                    {permissionQueue.length > 1 && (
                      <span className='px-6px py-1px rounded-full bg-orange-500/20 text-orange-400 text-10px font-medium'>
                        1 of {permissionQueue.length}
                      </span>
                    )}
                  </div>
                  <div className='p-14px rounded-8px border border-orange-500/30 bg-bg-2 shadow-sm flex flex-col gap-10px'>
                    <div className='text-13px font-semibold text-t-primary'>{activePermission.description}</div>
                    <div className='text-12px text-t-secondary'>
                      This agent action requires confirmation before proceeding.
                    </div>
                    <div className='flex items-center gap-8px flex-wrap pt-4px'>
                      {activePermission.options && activePermission.options.length > 0 ? (
                        activePermission.options.map((opt) => (
                          <Button
                            key={opt.option_id || opt.name}
                            type={
                              opt.kind?.includes('allow') || opt.option_id?.includes('allow') ? 'primary' : 'default'
                            }
                            status={
                              opt.kind?.includes('deny') ||
                              opt.kind?.includes('reject') ||
                              opt.option_id?.includes('deny') ||
                              opt.option_id?.includes('reject')
                                ? 'danger'
                                : 'default'
                            }
                            size='small'
                            onClick={() => void handleResolvePermission(opt.option_id)}
                          >
                            {opt.name || opt.option_id || 'Allow'}
                          </Button>
                        ))
                      ) : (
                        <>
                          <Button
                            type='primary'
                            size='small'
                            onClick={() => void handleResolvePermission('proceed_once')}
                          >
                            Allow Once
                          </Button>
                          <Button size='small' status='danger' onClick={() => void handleResolvePermission('deny')}>
                            Deny
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Live execution indicator */}
            {isExecuting && (
              <div className='flex gap-12px max-w-800px w-full mr-auto'>
                <div className='size-32px rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center justify-center text-14px shrink-0 mt-2px shadow-sm'>
                  {activeProject ? (
                    <FolderClose size={16} theme='outline' className='text-amber-400' />
                  ) : activeTeam ? (
                    <Peoples size={16} theme='outline' className='text-primary' />
                  ) : activeTargetAgent ? (
                    <Robot size={16} theme='outline' className='text-primary' />
                  ) : (
                    '👑'
                  )}
                </div>
                <div className='flex flex-col gap-4px max-w-[85%]'>
                  <span className='text-11px font-mono text-t-tertiary px-2px'>
                    {currentTargetAgent.name} (
                    {isCeoChat
                      ? t('team.organization.delegating', { defaultValue: 'Delegating...' })
                      : t('team.organization.responding', { defaultValue: 'Responding...' })}
                    )
                  </span>
                  <div className='p-12px rounded-14px bg-[var(--color-bg-2)] border border-primary/30 text-t-primary rounded-tl-2px flex items-center gap-10px shadow-sm text-12px font-mono relative group'>
                    <Spin dot size={12} />
                    <div className='text-primary min-w-0'>
                      {streamingContent || liveToolMessages.length || liveStepText ? (
                        <OrgMessageContent
                          content={streamingContent}
                          toolMessages={liveToolMessages}
                          activityText={liveStepText}
                        />
                      ) : (
                        t('team.organization.processingDirective', { defaultValue: 'Processing directive...' })
                      )}
                    </div>
                    {streamingContent && (
                      <Button
                        size='mini'
                        type='text'
                        icon={<Copy size={11} theme='outline' />}
                        onClick={() => void copyToClipboard(streamingContent, 'streaming')}
                        aria-label='Copy streaming content'
                        className='!px-2px !h-16px text-t-tertiary hover:text-primary opacity-0 group-hover:opacity-100 transition-opacity'
                      />
                    )}
                    <Button
                      size='small'
                      type='text'
                      icon={<Close size={14} theme='outline' />}
                      onClick={stopExecution}
                      className='!text-11px ml-auto text-emerald-400 hover:text-emerald-300'
                    >
                      {t('team.organization.stop', { defaultValue: 'Stop' })}
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* Inline error with retry */}
            {errorState && !isExecuting && (
              <div className='flex gap-12px max-w-800px w-full mr-auto'>
                <div className='size-32px rounded-full bg-red-500/20 text-red-400 border border-red-500/30 flex items-center justify-center text-14px shrink-0 mt-2px shadow-sm'>
                  <Robot size={16} theme='outline' className='text-red-400' />
                </div>
                <div className='flex flex-col gap-4px max-w-[85%]'>
                  <div className='p-12px rounded-14px bg-red-500/10 border border-red-500/30 text-red-400 rounded-tl-2px flex items-center gap-10px shadow-sm text-12px font-mono'>
                    <span className='truncate'>{errorState.message}</span>
                    <Button
                      size='small'
                      type='primary'
                      icon={<Loading size={12} theme='outline' />}
                      onClick={retryExecution}
                      className='!text-11px ml-auto'
                    >
                      {t('team.organization.retry', { defaultValue: 'Retry' })}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Send Box */}
      <div className='p-16px border-t border-[var(--color-border-2)] bg-[var(--color-bg-2)] shrink-0 select-none'>
        <div className='max-w-860px mx-auto flex flex-col gap-8px'>
          {/* Show a "Connect a model" prompt if no model is configured */}
          {!currentAgentModel && (
            <div className='flex items-center gap-10px px-14px py-8px rounded-10px bg-orange-500/10 border border-orange-500/30 text-13px text-t-primary'>
              <span className='flex-1'>
                {t('team.organization.noModelConfigured', {
                  defaultValue: 'No AI model connected. Connect a model in Settings to start chatting.',
                })}
              </span>
              <Button
                size='small'
                type='secondary'
                onClick={() => void navigate('/settings/model')}
                className='!text-12px shrink-0'
              >
                {t('team.organization.goToSettings', { defaultValue: 'Open Settings' })}
              </Button>
            </div>
          )}
          <div className='relative rounded-12px border border-[var(--color-border-2)] focus-within:border-primary bg-[var(--color-bg-1)] shadow-sm transition-colors overflow-hidden'>
            <Input.TextArea
              rows={3}
              value={inputPrompt}
              onChange={handleInputChange}
              onKeyDown={handleKeyDown}
              disabled={isExecuting || !currentAgentModel}
              placeholder={placeholderText}
              className='!border-none !bg-transparent !p-12px !text-13px resize-none'
              autoFocus
            />

            <div className='flex items-center justify-between px-12px py-6px border-t border-[var(--color-border-2)]/40 bg-[var(--color-bg-2)]/50'>
              <div className='flex items-center gap-8px min-w-0 flex-wrap'>
                <span className='hidden sm:inline text-12px font-mono text-t-tertiary truncate'>
                  Press <kbd className='px-4px py-1px rounded bg-fill-2 text-t-secondary'>Enter</kbd> to send,{' '}
                  <kbd className='px-4px py-1px rounded bg-fill-2 text-t-secondary'>Shift+Enter</kbd> for new line
                </span>
              </div>

              <div className='flex items-center gap-4px shrink-0'>
                <Button
                  size='mini'
                  type='text'
                  icon={<Copy size={13} theme='outline' />}
                  disabled={!inputPrompt.trim()}
                  onClick={() => void copyToClipboard(inputPrompt, 'input')}
                  aria-label='Copy input'
                  className='!rounded-8px !h-26px !px-8px text-t-secondary hover:text-primary disabled:opacity-50'
                />
                <Button
                  type='primary'
                  size='small'
                  icon={isExecuting ? <Close size={13} theme='outline' /> : <Send size={13} theme='outline' />}
                  loading={false}
                  disabled={!inputPrompt.trim() || isExecuting || !currentAgentModel}
                  onClick={() => void (isExecuting ? stopExecution() : handleSendMessage())}
                  className='!rounded-8px !px-14px !h-28px !font-medium shrink-0'
                >
                  {isExecuting
                    ? t('team.organization.stop', { defaultValue: 'Stop' })
                    : t('team.organization.send', { defaultValue: 'Send' })}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <OrgMasterFolderModal visible={isMasterModalOpen} onClose={() => setIsMasterModalOpen(false)} />

      {editingMember && (
        <OrgEntityEditModal
          visible={Boolean(editingMember)}
          entity='member'
          data={editingMember}
          context={{
            departmentId: activeDept?.id,
            teamId: activeTeam?.id,
          }}
          onClose={() => setEditingMember(null)}
          onSave={handleSaveMember}
        />
      )}

      {knowledgeMember && (
        <MemberKnowledgePanel
          memberKey={`org:${knowledgeMember.id}`}
          memberName={knowledgeMember.name}
          visible={Boolean(knowledgeMember)}
          onClose={() => setKnowledgeMember(null)}
        />
      )}
    </div>
  );
};

export default React.memo(OrgChatView);
