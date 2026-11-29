/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

/** Separates legacy execution notices without hiding reply text or code examples. */
export const splitMessageActivity = (content: string): { reply: string; activity: string } => {
  const reply: string[] = [];
  const activity: string[] = [];
  let fence: string | null = null;
  for (const line of content.split('\n')) {
    const marker = line.trimStart().match(/^(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      reply.push(line);
      continue;
    }
    if (!fence && /^\s*(?:\[Tool: [^\]\r\n]+\]|Agent is waiting for permission\/answer:)/.test(line)) {
      activity.push(line);
    } else {
      reply.push(line);
    }
  }
  return { reply: activity.length ? reply.join('\n').trim() : content, activity: activity.join('\n') };
};
