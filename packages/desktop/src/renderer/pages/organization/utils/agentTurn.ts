/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { OrgDelegationEngine } from './orgDelegationEngine';
import { runCeoTurn, type CeoEvent } from './ceoExecutionService';
import { buildOrgDirectory, getOrgDirectoryPrompt } from './orgDirectory';
import type { ToolMessage } from '@/common/chat/normalizeToolCall';
import { createAsyncEventQueue } from '@/common/utils';
import { memberHandbook } from '@/common/adapter/ipcBridge';
import { buildOrgTeamKnowledge } from '../store/orgTeamKnowledge';
import {
  loadKnowledgeRepoMaps,
  resolveEntityKnowledgeInstructions,
  withKnowledgeTaskLock,
} from '@/renderer/components/knowledge';
import type { OrgAgentMember, OrgConversation, OrgHierarchy, OrgProject } from '@/types/organization';

export type OrgChatTargetType = 'ceo' | 'department_head' | 'project_head' | 'member';

export type OrgChatTarget = {
  type: OrgChatTargetType;
  id: string;
  projectId?: string;
  createNew?: boolean;
};

export type AgentTurnEventType = 'text-delta' | 'step' | 'tool-activity' | 'created-entities' | 'error' | 'done';

export interface AgentTurnEvent {
  type: AgentTurnEventType;
  data: {
    text?: string;
    step?: { fromName: string; toName: string; message: string };
    toolMessages?: ToolMessage[];
    durationMs?: number;
    createdEntities?: CeoEvent['data']['createdEntities'];
    error?: string;
    finalSynthesis?: string;
    backendConversationId?: string;
  };
}

export interface RunAgentTurnOptions {
  hierarchy: OrgHierarchy;
  projects: OrgProject[];
  threadId: string;
  target: OrgChatTarget;
  userText: string;
  agent: OrgAgentMember;
  members?: OrgAgentMember[];
  workspacePath: string;
  systemContext: string;
  conversation?: OrgConversation | null;
  isCeo?: boolean;
  onNodeStatusUpdate?: (nodeId: string, status: string) => void;
  signal?: AbortSignal;
}

export interface RunAgentTurnResult {
  events: AsyncIterable<AgentTurnEvent>;
  cancel: () => Promise<void>;
}

export function runAgentTurn(options: RunAgentTurnOptions): RunAgentTurnResult {
  const {
    hierarchy,
    projects,
    threadId,
    target,
    userText,
    agent,
    members,
    workspacePath,
    systemContext,
    conversation,
    isCeo,
    onNodeStatusUpdate,
    signal,
  } = options;

  const directoryDoc = buildOrgDirectory({ hierarchy, projects, members });
  const directoryBlock = getOrgDirectoryPrompt(directoryDoc, {
    conversationId: conversation?.backendConversationId || conversation?.id,
  });

  if (isCeo || target.type === 'ceo') {
    const msgs = conversation?.messages || [];
    const lastAssistantIdx = msgs.findLastIndex((m) => m.role === 'assistant');
    const recentSystemMsgs = msgs
      .slice(lastAssistantIdx >= 0 ? lastAssistantIdx + 1 : 0)
      .filter((m) => m.role === 'system' && m.content);

    let effectivePrompt = `${directoryBlock}\n\n${userText}`;
    if (recentSystemMsgs.length > 0) {
      const systemContextPrefix = recentSystemMsgs.map((m) => m.content).join('\n\n');
      effectivePrompt = `${directoryBlock}\n\n${systemContextPrefix}\n\n${userText}`;
    }

    const effectiveCeoAgent: OrgAgentMember = {
      ...hierarchy.rootCeo.ceoAgent,
      model: agent.model || hierarchy.rootCeo.ceoAgent.model,
      assistant_backend: agent.assistant_backend || hierarchy.rootCeo.ceoAgent.assistant_backend || 'aionrs',
    };
    const effectiveHierarchy: OrgHierarchy = {
      ...hierarchy,
      rootCeo: {
        ...hierarchy.rootCeo,
        ceoAgent: effectiveCeoAgent,
      },
    };

    const ceo = runCeoTurn(threadId, effectivePrompt, {
      hierarchy: effectiveHierarchy,
      projects,
      userPrompt: effectivePrompt,
      useRealExecution: true,
      onNodeStatusUpdate,
      signal,
      conversationId: conversation?.backendConversationId,
      conversation,
    });
    return {
      events: (async function* () {
        for await (const ev of ceo.events) {
          yield ev as AgentTurnEvent;
        }
      })(),
      cancel: ceo.cancel,
    };
  }

  let cancelled = false;
  let failed = false;
  const queue = createAsyncEventQueue<AgentTurnEvent>();
  const startedAt = Date.now();
  let latestToolMessages: ToolMessage[] = [];
  const cancel = async () => {
    cancelled = true;
    queue.close();
  };

  void (async () => {
    onNodeStatusUpdate?.(agent.id, 'working');
    try {
      const engine = new OrgDelegationEngine(hierarchy, undefined, undefined, onNodeStatusUpdate, {
        projects,
        onToolActivity: (toolMessages) => {
          if (cancelled) return;
          latestToolMessages = toolMessages;
          queue.push({ type: 'tool-activity', data: { toolMessages } });
        },
      });

      const convIdForKnowledge = conversation?.backendConversationId || conversation?.id;
      const knowledgeMaps = await loadKnowledgeRepoMaps();
      const enrichedDirectoryDoc = buildOrgDirectory({
        hierarchy,
        projects,
        members,
        knowledgeReposByMemberId: knowledgeMaps.byMemberId,
        knowledgeReposByProjectId: knowledgeMaps.byProjectId,
      });
      const enrichedDirectoryBlock = getOrgDirectoryPrompt(enrichedDirectoryDoc, {
        conversationId: convIdForKnowledge,
      });

      const targetProjectId = target.projectId || conversation?.projectId;
      const targetProject = targetProjectId ? projects.find((p) => p.id === targetProjectId) : undefined;

      let handbookBlock = '';
      try {
        const memberKey = `org:${agent.id}`;
        const hb = await memberHandbook.getInjectedBlock({
          memberKey,
          conversationId: convIdForKnowledge,
          model: agent.model?.modelId,
        });
        if (hb?.promptBlock) {
          handbookBlock = hb.promptBlock;
        }
      } catch (err) {
        console.warn('[agentTurn] Failed to load agent handbook:', err);
      }

      const knowledgeRes = await resolveEntityKnowledgeInstructions({
        memberKey: `org:${agent.id}`,
        memberName: agent.name,
        projectId: targetProject?.id,
        projectRepoIds: targetProject?.context?.repos,
        conversationId: convIdForKnowledge,
      });
      const teamKnowledge =
        agent.role === 'team_lead' && targetProject?.backendTeamId
          ? await buildOrgTeamKnowledge(targetProject.backendTeamId)
          : '';
      const knowledgeBlock = [knowledgeRes.instructions, teamKnowledge].filter(Boolean).join('\n\n');

      const priorMessages = !conversation?.backendConversationId
        ? (conversation?.messages ?? [])
            .slice(0, -1)
            .filter((message) => message.role === 'user' || message.role === 'assistant')
            .slice(-30)
        : [];
      const conversationHistory = priorMessages
        .map((message) => `${message.role === 'user' ? 'User' : agent.name}: ${message.content}`)
        .join('\n\n')
        .slice(-24_000);
      const promptBlocks = [
        enrichedDirectoryBlock,
        handbookBlock,
        knowledgeBlock,
        systemContext,
        conversationHistory ? `Previous conversation:\n${conversationHistory}` : '',
      ].filter(Boolean);
      const composedPrompt = `${promptBlocks.join('\n\n')}\n\n---\nUser: ${userText}`;
      // For Team Lead agents in direct chat, inject workspace path into the system prompt
      // so the agent knows which path to pass when it calls scan_folder autonomously.
      const resolvedWorkspace = workspacePath || agent.workspacePath || hierarchy.rootCeo.workspacePath || '';
      let resolvedSystemPrompt = agent.systemPrompt || undefined;
      if (agent.role === 'team_lead' && resolvedWorkspace) {
        const basePrompt =
          resolvedSystemPrompt ||
          `You are ${agent.name}, Team Lead. Coordinate and address the user's directive directly.`;
        // Inject workspace path into the prompt if it isn't already there
        if (!basePrompt.includes(resolvedWorkspace)) {
          resolvedSystemPrompt = `${basePrompt}\n\nCurrent workspace folder: "${resolvedWorkspace}"\nWhen calling scan_folder or inspecting files, use this path: scan_folder({ path: "${resolvedWorkspace}" })\nYou have full access to inspect, read, create, and modify files (scan_folder, list_dir, read_file, write_file, run_shell) and manage teams (hire_member, assign_member, create_team, list_org).\nNEVER ask the user to run tools for you — call them yourself.`;
        } else {
          resolvedSystemPrompt = basePrompt;
        }
      }

      const response = await withKnowledgeTaskLock(knowledgeRes.repoIds, () =>
        engine.executeDirectMessage(
          agent,
          composedPrompt,
          resolvedWorkspace,
          true,
          resolvedSystemPrompt,
          conversation?.backendConversationId,
          targetProject?.id
        )
      );

      if (cancelled) return;

      if (response) {
        queue.push({ type: 'text-delta', data: { text: response } });
      }
      const finalTools = engine.lastToolMessages?.length ? engine.lastToolMessages : latestToolMessages;
      queue.push({
        type: 'done',
        data: {
          finalSynthesis: response || '',
          backendConversationId: engine.lastBackendConversationId,
          toolMessages: finalTools.length > 0 ? finalTools : undefined,
          durationMs: Date.now() - startedAt,
        },
      });
    } catch (err) {
      if (cancelled) return;
      failed = true;
      queue.push({
        type: 'error',
        data: { error: err instanceof Error ? err.message : String(err) },
      });
    } finally {
      onNodeStatusUpdate?.(agent.id, cancelled ? 'idle' : failed ? 'error' : 'recently_finished');
      queue.close();
    }
  })();

  return { events: queue.iterate(), cancel };
}

export function buildAgentSystemContext(opts: {
  agent: OrgAgentMember;
  projectName?: string;
  projectGoal?: string;
  workspacePath?: string;
  workspacePaths?: string[];
  departmentName?: string;
  roleLabel?: string;
}): string {
  const parts: string[] = [];
  parts.push('[Org Agent Context]');
  parts.push(`Role: ${opts.roleLabel || opts.agent.role || 'Agent'} (${opts.agent.name})`);
  if (opts.departmentName) parts.push(`Department: ${opts.departmentName}`);
  if (opts.projectName) parts.push(`Project: ${opts.projectName}`);
  if (opts.projectGoal) parts.push(`Goal: ${opts.projectGoal}`);
  if (opts.workspacePath) parts.push(`Workspace: ${opts.workspacePath}`);
  if (opts.workspacePaths && opts.workspacePaths.length > 1) {
    parts.push('Assigned folders available in this session:');
    for (const folderPath of opts.workspacePaths) parts.push(`- ${folderPath}`);
    parts.push('Work across all assigned folders as needed. Keep file operations inside the listed folders.');
  }
  // Remind Team Lead agents of their autonomous tool access
  if (opts.agent.role === 'team_lead' && opts.workspacePath) {
    parts.push('');
    parts.push(
      `TOOL REMINDER: You have full access to scan_folder, hire_member, assign_member, create_team, list_org, as well as file execution tools: list_dir, read_file, write_file, and run_shell.`
    );
    parts.push(
      `To inspect your workspace, call: scan_folder({ path: "${opts.workspacePath}" }) or list_dir({ path: "${opts.workspacePath}" })`
    );
    parts.push(`To create or edit files, call write_file. To run terminal commands, call run_shell.`);
    parts.push(`NEVER ask the user to run tools for you — call them yourself.`);
  }
  return parts.join('\n');
}
