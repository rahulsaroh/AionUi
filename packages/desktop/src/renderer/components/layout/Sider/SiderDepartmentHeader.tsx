/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Button, Dropdown, Menu, Tooltip } from '@arco-design/web-react';
import { Down, MessageOne, MoreOne, Right } from '@icon-park/react';
import classNames from 'classnames';
import { useTranslation } from 'react-i18next';
import type { SiderTooltipProps } from '@renderer/utils/ui/siderTooltip';
import type { OrgDepartmentNode, OrgNodeStatus } from '@/types/organization';
import { ORG_THEME_PALETTE } from '@/renderer/pages/organization/utils/orgTheme';

export type DepartmentRowAction = 'edit' | 'set-folder' | 'add-project' | 'add-team';

type SiderDepartmentHeaderProps = {
  department: OrgDepartmentNode;
  status: OrgNodeStatus;
  isSelected: boolean;
  isExpanded: boolean;
  teamsCount: number;
  projectsCount: number;
  subTab: 'chats' | 'teams' | 'projects';
  onOpenChat: () => void;
  onNewChat?: () => void;
  onToggleExpand: () => void;
  onToggleSubTab: (tab: 'chats' | 'teams' | 'projects') => void;
  onAction: (action: DepartmentRowAction) => void;
  siderTooltipProps: SiderTooltipProps;
};

export const SiderDepartmentHeader: React.FC<SiderDepartmentHeaderProps> = ({
  department,
  status,
  isSelected,
  isExpanded,
  teamsCount: _teamsCount,
  projectsCount: _projectsCount,
  subTab,
  onOpenChat,
  onNewChat,
  onToggleExpand,
  onToggleSubTab,
  onAction,
  siderTooltipProps,
}) => {
  const { t } = useTranslation();
  const theme = ORG_THEME_PALETTE[status];

  const moreLabel = t('team.organization.moreActions', { defaultValue: 'More actions' });
  const talkToHeadLabel = t('team.organization.talkToDepartmentHead', { defaultValue: 'Talk to Department Head' });
  const newHeadChatLabel = t('team.organization.newDepartmentHeadChat', {
    defaultValue: 'New Chat with Department Head',
  });

  const menu = (
    <Menu>
      <Menu.Item key='chat' onClick={() => onOpenChat()}>
        {talkToHeadLabel}
      </Menu.Item>
      {onNewChat && (
        <Menu.Item key='new-chat' onClick={() => onNewChat()}>
          {newHeadChatLabel}
        </Menu.Item>
      )}
      <Menu.Item key='edit' onClick={() => onAction('edit')}>
        {t('team.organization.editDepartment', { defaultValue: 'Edit Department' })}
      </Menu.Item>
      <Menu.Item key='set-folder' onClick={() => onAction('set-folder')}>
        {t('team.organization.setFolder', { defaultValue: 'Set Folder' })}
      </Menu.Item>
      <Menu.Item key='add-project' onClick={() => onAction('add-project')}>
        {t('team.organization.addProject', { defaultValue: 'Add Project' })}
      </Menu.Item>
      <Menu.Item key='add-team' onClick={() => onAction('add-team')}>
        {t('team.organization.addTeammate')}
      </Menu.Item>
    </Menu>
  );

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        onOpenChat();
      }}
      className={classNames(
        'group flex items-center justify-between px-10px py-7px cursor-pointer transition-colors text-12px select-none min-h-34px',
        isExpanded && 'border-b border-[var(--color-border-2)]/75',
        isSelected
          ? 'bg-[color-mix(in_srgb,var(--primary)_10%,transparent)] text-t-primary'
          : 'hover:bg-fill-2/60 text-t-primary'
      )}
    >
      <div className='flex items-center gap-6px min-w-0 flex-1 mr-6px'>
        <span
          role='button'
          tabIndex={0}
          className='size-16px rounded-4px flex items-center justify-center shrink-0 cursor-pointer text-t-tertiary hover:text-t-primary hover:bg-fill-3 transition-colors'
          onClick={(e) => {
            e.stopPropagation();
            onToggleExpand();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              onToggleExpand();
            }
          }}
          aria-expanded={isExpanded}
          aria-label={
            isExpanded
              ? t('team.organization.collapse', { defaultValue: 'Collapse' })
              : t('team.organization.expand', { defaultValue: 'Expand' })
          }
        >
          {isExpanded ? <Down size={11} theme='outline' /> : <Right size={11} theme='outline' />}
        </span>
        <span
          className='size-6px rounded-full shrink-0'
          style={{
            backgroundColor: theme.borderColor,
            boxShadow: status === 'working' ? `0 0 6px ${theme.borderColor}` : undefined,
          }}
        />
        <span
          className='font-semibold truncate text-12px text-t-primary'
          title={department.name}
          aria-label={t('team.organization.openDepartmentChat', {
            defaultValue: 'Open chat with {{name}}',
            name: department.name,
          })}
        >
          {department.name}
        </span>
      </div>
      <div className='flex items-center gap-4px shrink-0'>
        <div className='flex items-center bg-[var(--bg-2)] border border-[var(--color-border-2)] rounded-6px p-1px shrink-0'>
          <Button
            type='text'
            size='mini'
            onClick={(e) => {
              e.stopPropagation();
              onToggleSubTab('chats');
            }}
            className={classNames(
              '!px-6px !py-0 !h-18px text-10px rounded-4px',
              subTab === 'chats'
                ? '!bg-[var(--color-fill-3)] !text-t-primary !font-semibold'
                : '!bg-transparent !text-t-tertiary'
            )}
            aria-pressed={subTab === 'chats'}
          >
            {t('team.organization.chatsTab')}
          </Button>
          <Button
            type='text'
            size='mini'
            onClick={(e) => {
              e.stopPropagation();
              onToggleSubTab('teams');
            }}
            className={classNames(
              '!px-6px !py-0 !h-18px text-10px transition-colors shrink-0 rounded-4px leading-none border-none',
              subTab === 'teams'
                ? '!bg-[var(--color-fill-3)] !text-t-primary !font-semibold'
                : '!bg-transparent !text-t-tertiary hover:!text-t-primary'
            )}
            aria-pressed={subTab === 'teams'}
          >
            {t('team.organization.teammates')}
          </Button>
          <Button
            type='text'
            size='mini'
            onClick={(e) => {
              e.stopPropagation();
              onToggleSubTab('projects');
            }}
            className={classNames(
              '!px-6px !py-0 !h-18px text-10px transition-colors shrink-0 rounded-4px leading-none border-none',
              subTab === 'projects'
                ? '!bg-[var(--color-fill-3)] !text-t-primary !font-semibold'
                : '!bg-transparent !text-t-tertiary hover:!text-t-primary'
            )}
            aria-pressed={subTab === 'projects'}
          >
            {t('team.organization.projectsTab', { defaultValue: 'Projects' })}
          </Button>
        </div>
        <div className='flex items-center gap-2px shrink-0' onClick={(e) => e.stopPropagation()}>
          <Tooltip {...siderTooltipProps} content={talkToHeadLabel} position='top'>
            <Button
              type='text'
              size='mini'
              onClick={() => onOpenChat()}
              className='!p-0 !h-20px !w-18px flex items-center justify-center text-t-tertiary hover:text-primary transition-colors shrink-0 border-none opacity-75 group-hover:opacity-100'
              aria-label={`${talkToHeadLabel}: ${department.name}`}
            >
              <MessageOne size={13} theme='outline' />
            </Button>
          </Tooltip>
          <Dropdown trigger='click' position='br' droplist={menu}>
            <Button
              type='text'
              size='mini'
              className='!p-0 !h-20px !w-18px flex items-center justify-center text-t-tertiary hover:text-t-primary transition-colors shrink-0 border-none opacity-65 group-hover:opacity-100'
              aria-label={moreLabel}
            >
              <MoreOne size={13} theme='outline' />
            </Button>
          </Dropdown>
        </div>
      </div>
    </div>
  );
};

export default React.memo(SiderDepartmentHeader);
