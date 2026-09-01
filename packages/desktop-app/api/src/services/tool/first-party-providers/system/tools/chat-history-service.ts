import * as fs from 'fs';
import * as path from 'path';

import { PathManager } from '../../../../../utils/path-manager';
import {
  hasSessionTimelineEntries,
  readRecentSessionTimelineEntries,
} from '../../../../chat/session-timeline-log';

export const TOOL_RESPONSE_PREVIEW_LIMIT = 500;

export interface ChatHistoryEntry {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp?: string;
  metadata?: Record<string, unknown>;
  truncated?: boolean;
  toolName?: string;
}

export function loadConversationHistory(options: {
  agentId: string;
  sessionId: string;
  limit?: number;
}): ChatHistoryEntry[] {
  const { agentId, sessionId, limit = 20 } = options;
  const canonicalSessionPath = path.join(PathManager.getUserDataPath(), 'sessions', sessionId);
  const legacySessionPath = path.join(
    PathManager.getUserDataPath(),
    'agents',
    agentId,
    'sessions',
    sessionId
  );
  const canonicalHasTimeline = hasSessionTimelineEntries(canonicalSessionPath);
  const legacyHasTimeline = hasSessionTimelineEntries(legacySessionPath);
  const sessionPath = canonicalHasTimeline
    ? canonicalSessionPath
    : legacyHasTimeline
      ? legacySessionPath
      : fs.existsSync(canonicalSessionPath)
        ? canonicalSessionPath
        : legacySessionPath;
  if (!fs.existsSync(sessionPath)) {
    return [];
  }

  const entries: ChatHistoryEntry[] = [];
  for (const record of readRecentSessionTimelineEntries(sessionPath, { limit })) {
    try {
      if (!record || typeof record !== 'object' || typeof record.role !== 'string') {
        continue;
      }

      const rawContent = record.content as unknown;
      let content = '';
      if (typeof rawContent === 'string') {
        content = rawContent;
      } else if (Array.isArray(rawContent)) {
        content = rawContent
          .map((chunk: any) => (typeof chunk?.text === 'string' ? chunk.text : ''))
          .filter(Boolean)
          .join('\n');
      }

      if (!content.trim()) {
        continue;
      }

      let truncated = false;
      if (record.role === 'tool' && content.length > TOOL_RESPONSE_PREVIEW_LIMIT) {
        content = `${content.slice(0, TOOL_RESPONSE_PREVIEW_LIMIT)}… [tool output truncated to ${TOOL_RESPONSE_PREVIEW_LIMIT} chars]`;
        truncated = true;
      }

      entries.push({
        role: record.role,
        content,
        timestamp: typeof record.timestamp === 'string' ? record.timestamp : undefined,
        metadata:
          typeof record.metadata === 'object' && record.metadata ? record.metadata : undefined,
        truncated,
        toolName: typeof record.tool_name === 'string' ? record.tool_name : undefined,
      });
    } catch (error) {
      console.warn('⚠️ [ChatHistoryUtils] Failed to parse session timeline entry:', error);
    }
  }

  if (entries.length === 0) {
    return [];
  }

  const start = Math.max(0, entries.length - limit);
  return entries.slice(start);
}

export function formatConversationHistory(entries: ChatHistoryEntry[]): string {
  if (entries.length === 0) {
    return '(no previous conversation)';
  }

  return entries
    .map(entry => {
      const timestamp = entry.timestamp ? new Date(entry.timestamp).toISOString() : 'unknown time';
      const roleLabel = entry.role.charAt(0).toUpperCase() + entry.role.slice(1);
      return `[${timestamp}] ${roleLabel}: ${entry.content}`;
    })
    .join('\n');
}
