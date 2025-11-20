import * as fs from 'fs';
import * as path from 'path';

import { CallToolResult } from '@aglit-ai/types';

import { PathManager } from '../../../../../utils/path-manager';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';
import { loadConversationHistory, formatConversationHistory } from './chat-history-service';

interface ViewChatArgs {
  agent_id?: string;
  session_id?: string;
  limit?: number;
}

export class ViewChatTool extends BaseTool {
  get id(): string {
    return '1p_system_view_chat';
  }

  get description(): string {
    return 'Return the recent chat history for a session. Tool responses are truncated to keep replies lightweight—use this for quick audits before sending follow-ups.';
  }

  get shortDescription(): string {
    return 'View chat history';
  }

  get categories(): string[] {
    return ['System', 'Chat'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agent_id: {
          type: 'string',
          description: 'Agent ID whose chat history should be viewed (defaults to active agent).',
        },
        session_id: {
          type: 'string',
          description: 'Session ID to inspect (defaults to current session).',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of messages to include (default 20).',
          minimum: 1,
          maximum: 200,
        },
      },
      required: [],
    };
  }

  async execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const parsed: ViewChatArgs = args;
    const agentId = this.resolveAgentId(parsed.agent_id, context);
    if (!agentId) {
      return this.createErrorResult('Agent ID is required to view chat history.');
    }

    const sessionId = this.resolveSessionId(parsed.session_id, context);
    if (!sessionId) {
      return this.createErrorResult('Session ID is required to view chat history.');
    }

    const sessionPath = path.join(
      PathManager.getUserDataPath(),
      'agents',
      agentId,
      'sessions',
      sessionId
    );
    if (!this.sessionExists(sessionPath)) {
      return this.createErrorResult(
        `Session '${sessionId}' does not exist for agent '${agentId}'.`
      );
    }

    const limit =
      typeof parsed.limit === 'number' && Number.isFinite(parsed.limit)
        ? Math.min(Math.max(Math.trunc(parsed.limit), 1), 200)
        : 20;
    const history = loadConversationHistory({ agentId, sessionId, limit });

    if (history.length === 0) {
      return {
        content: [
          { type: 'text', text: `ℹ️ No chat history recorded yet for session ${sessionId}.` },
        ],
        isError: false,
        _meta: { agentId, sessionId, entries: [] },
      };
    }

    const summary = formatConversationHistory(history);
    const formattedList = history.map(entry => ({
      role: entry.role,
      content: entry.content,
      timestamp: entry.timestamp,
      truncated: entry.truncated,
    }));

    return {
      content: [{ type: 'text', text: summary }],
      isError: false,
      _meta: {
        agentId,
        sessionId,
        entries: formattedList,
      },
    };
  }

  private resolveAgentId(argAgentId?: string, context?: ToolExecutionContext): string | null {
    const explicit = typeof argAgentId === 'string' ? argAgentId.trim() : '';
    if (explicit) {
      return explicit;
    }
    const contextAgent = context?.agentId?.trim();
    return contextAgent && contextAgent.length > 0 ? contextAgent : null;
  }

  private resolveSessionId(argSessionId?: string, context?: ToolExecutionContext): string | null {
    const explicit = typeof argSessionId === 'string' ? argSessionId.trim() : '';
    if (explicit) {
      return explicit;
    }
    const contextSession = context?.sessionId?.trim();
    return contextSession && contextSession.length > 0 ? contextSession : null;
  }

  private sessionExists(sessionPath: string): boolean {
    return (
      fs.existsSync(sessionPath) && fs.existsSync(path.join(sessionPath, 'conversation.jsonl'))
    );
  }
}
