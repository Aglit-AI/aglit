import { CallToolResult } from '@aglit-ai/types';
import { ChatHistoryService } from '../../../../chat/chat-history-service';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

interface ViewSessionArgs {
  agentId: string;
  sessionId: string;
  includeMessages?: boolean;
  includeToolExecutions?: boolean;
}

export class ViewSessionTool extends BaseAgentBuilderTool {
  get id(): string {
    return 'p1_system_view_session';
  }

  get name(): string {
    return 'p1_system_view_session';
  }

  get description(): string {
    return 'Retrieve a recorded session for an agent test, including conversation summaries and tool executions.';
  }

  get shortDescription(): string {
    return 'Inspect agent test sessions';
  }

  get categories(): string[] {
    return ['System'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get autoExecute(): boolean {
    return true;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        agentId: {
          type: 'string',
          description: 'Agent ID associated with the session',
        },
        sessionId: {
          type: 'string',
          description: 'Session identifier returned by test_agent',
        },
        includeMessages: {
          type: 'boolean',
          description: 'Include full message transcript',
        },
        includeToolExecutions: {
          type: 'boolean',
          description: 'Include recorded MCP tool executions',
        },
      },
      required: ['agentId', 'sessionId'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean' },
        agentId: { type: 'string' },
        sessionId: { type: 'string' },
        summary: { type: 'string' },
        messageCount: { type: 'number' },
        lastActivity: { type: 'string' },
        conversation: { type: 'object' },
      },
      required: ['success', 'agentId', 'sessionId', 'summary'],
    };
  }

  async execute(rawArgs: Record<string, any>): Promise<CallToolResult> {
    try {
      const args = rawArgs as ViewSessionArgs;
      const { agentId, sessionId } = args;

      if (!agentId || !sessionId) {
        return this.createErrorResult('agentId and sessionId are required');
      }

      const sessionsService = this.sessionsService ?? ChatHistoryServiceSingleton.getInstance();
      const conversation = await sessionsService.getConversationById(sessionId, agentId);

      if (!conversation) {
        return this.createErrorResult(`Session not found for agent ${agentId}: ${sessionId}`);
      }

      const messageCount = Array.isArray(conversation.messages) ? conversation.messages.length : 0;
      const toolCount = Array.isArray(conversation.toolExecutions)
        ? conversation.toolExecutions.length
        : 0;
      const summaryParts: string[] = [
        `Session ${sessionId} for agent ${conversation.agentName || agentId} has ${messageCount} message(s) and ${toolCount} tool execution(s).`,
        `Last activity: ${conversation.lastActivity.toISOString()}`,
      ];

      if (conversation.sessionContext?.hasError) {
        summaryParts.push('⚠️ Tool errors were detected during this run.');
      }

      const result = {
        success: true,
        agentId,
        sessionId,
        summary: summaryParts.join('\n'),
        messageCount,
        lastActivity: conversation.lastActivity.toISOString(),
        conversation: {
          ...conversation,
          messages: args.includeMessages ? conversation.messages : undefined,
          toolExecutions: args.includeToolExecutions ? conversation.toolExecutions : undefined,
        },
      };

      return this.createSuccessResult(
        result,
        `${result.summary}\nUse the session data above for deeper analysis.`
      );
    } catch (error) {
      return this.createErrorResult(
        `Failed to view session: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

/**
 * Lazy singleton helper to access ChatHistoryService when dependency injection is unavailable.
 */
class ChatHistoryServiceSingleton {
  private static instance: ChatHistoryService | null = null;

  static getInstance(): ChatHistoryService {
    if (!ChatHistoryServiceSingleton.instance) {
      const { container } = require('tsyringe');
      ChatHistoryServiceSingleton.instance = container.resolve(ChatHistoryService);
    }
    return ChatHistoryServiceSingleton.instance!;
  }
}
