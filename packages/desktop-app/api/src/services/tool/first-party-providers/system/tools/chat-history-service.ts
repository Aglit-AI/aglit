import * as fs from 'fs';
import * as path from 'path';

import { PathManager } from '../../../../../utils/path-manager';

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
  const sessionPath = path.join(
    PathManager.getUserDataPath(),
    'agents',
    agentId,
    'sessions',
    sessionId
  );
  const logPath = path.join(sessionPath, 'conversation.jsonl');

  if (!fs.existsSync(logPath)) {
    return [];
  }

  const lines = fs
    .readFileSync(logPath, 'utf-8')
    .trim()
    .split('\n')
    .filter(line => line.trim().length > 0);

  const entries: ChatHistoryEntry[] = [];
  for (const line of lines) {
    try {
      const record = JSON.parse(line);
      if (!record || typeof record !== 'object' || typeof record.role !== 'string') {
        continue;
      }

      let content = '';
      if (typeof record.content === 'string') {
        content = record.content;
      } else if (Array.isArray(record.content)) {
        content = record.content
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
      console.warn('⚠️ [ChatHistoryUtils] Failed to parse conversation log line:', error);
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
