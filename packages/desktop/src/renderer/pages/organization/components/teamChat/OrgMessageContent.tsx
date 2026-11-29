/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useId, useMemo, useState } from 'react';
import { Button } from '@arco-design/web-react';
import { Down, Right } from '@icon-park/react';
import { useTranslation } from 'react-i18next';
import type { ToolMessage } from '@/common/chat/normalizeToolCall';
import MessageToolGroupSummary from '@/renderer/pages/conversation/Messages/components/MessageToolGroupSummary';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Checkbox } from '@arco-design/web-react';
import styles from './TeamChat.module.css';
import { splitMessageActivity } from './messageActivity';

/** Keeps Organization execution details available without crowding the reply. */
export const OrgMessageContent: React.FC<{
  content: string;
  toolMessages?: ToolMessage[];
  durationMs?: number;
  activityText?: string | null;
}> = ({ content, toolMessages, durationMs, activityText }) => {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const { reply, activity } = useMemo(() => splitMessageActivity(content), [content]);
  const activityDetails = [activity, activityText].filter(Boolean).join('\n');
  const hasActivity = Boolean(activityDetails || toolMessages?.length);

  return (
    <>
      {hasActivity && (
        <div className='w-full whitespace-normal'>
          <Button
            type='text'
            size='small'
            className='!text-t-secondary !px-0'
            icon={expanded ? <Down size={12} aria-hidden /> : <Right size={12} aria-hidden />}
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={() => setExpanded((value) => !value)}
          >
            {t('messages.activity.usedTools', { defaultValue: 'Used tools' })}
          </Button>
          <div id={detailsId} hidden={!expanded} className='mb-8px'>
            {expanded && (
              <>
                {toolMessages && toolMessages.length > 0 && (
                  <MessageToolGroupSummary messages={toolMessages} durationMs={durationMs} />
                )}
                {activityDetails && (
                  <div className='whitespace-pre-wrap break-words text-t-secondary'>{activityDetails}</div>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {reply && (
        <div className={styles.reply}>
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{ input: ({ checked }) => <Checkbox checked={checked} disabled /> }}
          >
            {reply}
          </ReactMarkdown>
        </div>
      )}
    </>
  );
};
