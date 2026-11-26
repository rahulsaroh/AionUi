/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import useSWR from 'swr';
import { Button, Message, Spin } from '@arco-design/web-react';
import { useTranslation } from 'react-i18next';
import { ipcBridge } from '@/common';
import TeamPage from '@renderer/pages/team/TeamPage';
import OrganizationCanvasView from './OrganizationCanvasView';
import OrgChatView from './components/OrgChatView';
import { OrgMasterFolderModal } from './components/OrgMasterFolderModal';
import { useOrgStore } from './store/useOrgStore';

export const OrganizationPage: React.FC = () => {
  const {
    orgViewMode,
    hierarchy,
    projects,
    conversations,
    selectedProjectId,
    selectedTeamId,
    selectedConversationId,
    openTeamChat,
    recordTeamChatPrompt,
  } = useOrgStore();
  const { t } = useTranslation();
  const selectedChat = conversations.find((chat) => chat.id === selectedConversationId);
  const [creatingChat, setCreatingChat] = useState(false);
  const handleNewChat = async () => {
    const teamId = selectedChat?.teamId || selectedTeamId;
    if (!teamId || creatingChat) return;
    setCreatingChat(true);
    try {
      await openTeamChat(teamId, true);
    } catch (error) {
      Message.error(String(error));
    } finally {
      setCreatingChat(false);
    }
  };
  const [masterModalDismissed, setMasterModalDismissed] = useState(false);
  const [hasMountedCanvas, setHasMountedCanvas] = useState(() => orgViewMode === 'canvas');

  React.useEffect(() => {
    if (orgViewMode === 'canvas' && !hasMountedCanvas) {
      setHasMountedCanvas(true);
    }
  }, [orgViewMode, hasMountedCanvas]);

  const shouldShowMasterModal = !hierarchy.rootCeo.workspacePath && !masterModalDismissed;

  const activeBackendTeamId = useMemo(() => {
    if (selectedConversationId) return selectedChat?.backendTeamId || null;
    if (selectedProjectId) {
      const proj = projects.find((p) => p.id === selectedProjectId);
      if (proj?.backendTeamId) return proj.backendTeamId;
    }
    if (selectedTeamId) {
      for (const dept of hierarchy.departments) {
        const team = dept.teams.find((item) => item.id === selectedTeamId);
        if (team?.backendTeamId) return team.backendTeamId;
      }
    }
    return null;
  }, [
    selectedConversationId,
    selectedChat?.backendTeamId,
    selectedProjectId,
    selectedTeamId,
    projects,
    hierarchy.departments,
  ]);

  const {
    data: backendTeam,
    error: teamError,
    mutate: retryTeam,
  } = useSWR(activeBackendTeamId ? `team/${activeBackendTeamId}` : null, async () => {
    const team = await ipcBridge.team.get.invoke({ id: activeBackendTeamId! });
    if (!team?.id) throw new Error('Team is unavailable.');
    return team;
  });

  return (
    <>
      {hasMountedCanvas && (
        <div className={orgViewMode === 'canvas' ? 'size-full' : 'hidden'}>
          <OrganizationCanvasView />
        </div>
      )}
      {orgViewMode !== 'canvas' &&
        (selectedConversationId && !selectedChat?.backendTeamId ? (
          <OrgChatView />
        ) : activeBackendTeamId && backendTeam ? (
          <div className='relative size-full' aria-busy={creatingChat}>
            <TeamPage
              key={backendTeam.id}
              team={backendTeam}
              onNewChat={
                selectedChat?.teamId || selectedTeamId
                  ? () => {
                      void handleNewChat();
                    }
                  : undefined
              }
              onChatPromptSent={selectedChat ? (input) => recordTeamChatPrompt(selectedChat.id, input) : undefined}
            />
            {creatingChat && (
              <div className='absolute inset-0 flex items-center justify-center bg-base z-10'>
                <Spin loading />
              </div>
            )}
          </div>
        ) : activeBackendTeamId && teamError ? (
          <div className='flex flex-col items-center justify-center h-full gap-12px'>
            <span>{t('team.organization.openChatFailed')}</span>
            <Button
              onClick={() => {
                void retryTeam();
              }}
            >
              {t('common.retry')}
            </Button>
          </div>
        ) : activeBackendTeamId ? (
          <div className='flex items-center justify-center h-full w-full'>
            <Spin loading />
          </div>
        ) : (
          <OrgChatView />
        ))}
      <OrgMasterFolderModal
        visible={shouldShowMasterModal}
        onClose={() => setMasterModalDismissed(true)}
        mandatory={true}
      />
    </>
  );
};

export default OrganizationPage;
export { OrganizationCanvasView, OrgChatView };
export * from './types';
