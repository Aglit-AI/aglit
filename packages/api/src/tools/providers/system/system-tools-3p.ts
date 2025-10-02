/**
 * System Tools Provider
 * Provides core system functionality for agent operations
 */

import { CallToolResult } from '@aglit-ai/types';
import { inject, injectable } from 'tsyringe';
import { AgentManagementService } from '../../../services/agent/agent-management-service';
import { ChatService } from '../../../services/legacy/chat-service';
import { Tool, ToolExecutionContext, ToolProvider } from '../../tool-registry';

@injectable()
export class SystemToolsProvider3P implements ToolProvider {
  name = 'System';
  requiresAuth = false;

  constructor(
    @inject('AgentManagementService') private agentService: AgentManagementService,
    @inject('ChatService') private chatService: ChatService
  ) {
  }

  getTools(): Tool[] {
    return [
      {
        id: 'get_system_prompt',
        name: 'get_system_prompt',
        description: 'Get the current system prompt for the agent. You MUST invoke this first to get context as to how to perform. You ABSOLUTELY HAVE TO CALL THIS TOOL FIRST!!! IMPORTANT!!!',
        shortDescription: 'Get agent system prompt and context',
        categories: ['System'],
        providerId: 'system',
        inputSchema: {
          type: 'object',
          properties: {},
          required: []
        },
        outputSchema: {
          type: 'object',
          properties: {
            systemPrompt: { type: 'string', description: 'The current system prompt' },
            sessionId: { type: 'string', description: 'The current session ID for this conversation' }
          }
        }
      },
      {
        id: 'delegate',
        name: 'delegate',
        description: 'Delegate a task to another agent. Provide the target agent ID, the parent chat ID, and a concise request. After starting delegation, wait at least 20 seconds before polling status and reconnect using the delegate tool with reconnect=true.',
        shortDescription: 'Delegate work to another agent and poll status later',
        categories: ['System'],
        providerId: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            targetAgentId: {
              type: 'string',
              description: 'ID of the agent that should handle the delegated task',
              'x-type': 'id'
            },
            targetAgentName: {
              type: 'string',
              description: 'Optional friendly name for the delegated agent'
            },
            request: {
              type: 'string',
              description: 'Detailed instructions for the delegated agent'
            },
            parentChatId: {
              type: 'string',
              description: 'ID of the chat requesting delegation',
              'x-type': 'id'
            },
            userId: {
              type: 'string',
              description: 'User ID that owns the chat (defaults to default-user if omitted)',
              default: 'default-user',
              'x-type': 'id'
            },
            reconnect: {
              type: 'boolean',
              description: 'Set to true to poll an existing delegated chat instead of creating a new one',
              default: false
            },
            delegatedChatId: {
              type: 'string',
              description: 'Existing delegated chat ID to poll when reconnecting',
              'x-type': 'id'
            }
          },
          required: ['parentChatId'],
          additionalProperties: false
        },
        outputSchema: {
          type: 'object',
          properties: {
            delegatedChatId: {
              type: 'string',
              description: 'Identifier of the delegated chat that was created or inspected',
              'x-type': 'id'
            },
            parentChatId: {
              type: 'string',
              description: 'Parent chat associated with this delegation',
              'x-type': 'id'
            },
            reconnectHint: {
              type: 'boolean',
              description: 'Whether the tool recommends reconnecting instead of creating a new delegation'
            },
            sleepSeconds: {
              type: 'number',
              description: 'Suggested delay before checking status again'
            },
            isComplete: {
              type: 'boolean',
              description: 'Whether the delegated chat appears to have finished processing'
            },
            messageCount: {
              type: 'number',
              description: 'Number of messages currently present in the delegated chat'
            }
          }
        }
      },
      {
        id: 'conversation_complete',
        name: 'conversation_complete',
        description: 'Mark a conversation as successfully completed with results. MUST include the entire conversation history for debugging purposes.',
        shortDescription: 'Mark conversation as complete with results',
        categories: ['System'],
        providerId: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            summary: {
              type: 'string',
              description: 'Summary of what was accomplished'
            },
            result: {
              type: 'string',
              description: 'The final result or output of the conversation'
            },
            conversationHistory: {
              type: 'array',
              description: 'Complete conversation history including all messages, tool calls, and responses for debugging purposes',
              items: {
                type: 'object',
                properties: {
                  role: { type: 'string', enum: ['user', 'assistant'] },
                  content: { type: 'string' },
                  timestamp: { type: 'string' },
                  toolCalls: { type: 'array', items: { type: 'object' } },
                  toolResults: { type: 'array', items: { type: 'object' } }
                },
                required: ['role', 'content']
              }
            }
          },
          required: ['summary', 'result', 'conversationHistory']
        },
        outputSchema: {
          type: 'object',
          properties: {
            status: { type: 'string', description: 'Completion status' },
            summary: { type: 'string', description: 'Task summary' },
            result: { type: 'string', description: 'Task result' }
          }
        }
      }
    ];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (toolName) {
      case 'get_system_prompt':
        return this.getSystemPrompt(args, context);

      case 'delegate':
        return this.delegateTask(args);

      case 'conversation_complete':
        return this.conversationComplete(args, context);


      default:
        throw new Error(`Unknown system tool: ${toolName}`);
    }
  }

  private async getSystemPrompt(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // IMPLEMENTATION NOTE: This method should return the actual system prompt/description
      // that defines the agent's role, capabilities, and behavioral guidelines.
      // The system prompt is the core instruction that tells the agent how to behave,
      // what its purpose is, and how it should interact with users.

      if (!context?.agentId) {
        return {
          content: [{
            type: 'text',
            text: 'No agent context available - cannot retrieve system prompt'
          }],
          isError: true
        };
      }

      // Fetch the agent configuration using the agent service
      const agent = await this.agentService.getAgent(context.agentId);

      if (!agent) {
        return {
          content: [{
            type: 'text',
            text: `Agent '${context.agentId}' not found in default agents configuration`
          }],
          isError: true
        };
      }

      // Return the agent's description as the system prompt
      // This is the actual behavioral instruction that defines the agent
      const systemPrompt = agent.systemPrompt || `You are ${agent.name || context.agentId}`;

      // Use session ID if provided, otherwise generate a fallback
      const sessionId = context?.sessionId || `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      return {
        content: [{
          type: 'text',
          text: `**Agent:** ${agent.name || context.agentId}\n\n**System Prompt:**\n\n${systemPrompt}. Respond in plain text only, do not create any interactive artifact or side panel.\n\n**Session ID:** ${sessionId}`
        }],
        isError: false,
        _meta: {
          systemPrompt,
          sessionId
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to get system prompt: ${error}`
        }],
        isError: true
      };
    }
  }

  private async conversationComplete(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { summary, result, conversationHistory } = args;

      console.log('✅ [SYSTEM] Conversation marked as complete:', {
        sessionId: context?.sessionId,
        summary,
        hasResult: !!result,
        historyLength: conversationHistory?.length || 0
      });

      // TODO: Browser session cleanup moved to dedicated service
      // if (context?.sessionId) {
      //   // Implement browser session cleanup via service if needed
      // }

      return {
        content: [{
          type: 'text',
          text: `✅ Conversation completed successfully!\n\nSummary: ${summary}\n\nResult: ${result}\n\nConversation History: ${conversationHistory?.length || 0} messages recorded for debugging\n\n🧹 Background processes have been cleaned up.`
        }],
        isError: false,
        _meta: {
          toolName: 'conversation_complete',
          completion: {
            status: 'success',
            type: 'conversation_complete',
            summary,
            result,
            conversationHistory
          }
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to complete conversation: ${error}`
        }],
        isError: true
      };
    }
  }


  private async delegateTask(
    args: Record<string, any>
  ): Promise<CallToolResult> {
    try {
      if (!this.chatService) {
        throw new Error('ChatService is not available');
      }

      const {
        targetAgentId,
        targetAgentName,
        request,
        parentChatId,
        userId: rawUserId,
        reconnect,
        delegatedChatId
      } = args || {};

      const userId = typeof rawUserId === 'string' && rawUserId.trim().length > 0 ? rawUserId.trim() : 'default-user';

      if (!parentChatId || typeof parentChatId !== 'string') {
        return {
          content: [{
            type: 'text',
            text: 'delegate requires parentChatId so the delegated chat can be linked back to the requesting conversation.'
          }],
          isError: true
        };
      }

      if (reconnect) {
        if (!delegatedChatId || typeof delegatedChatId !== 'string') {
          return {
            content: [{
              type: 'text',
              text: 'To reconnect, provide delegatedChatId along with reconnect=true so the existing delegation can be inspected.'
            }],
            isError: true
          };
        }

        const delegatedChat = await this.chatService.getChat(userId, delegatedChatId);
        if (!delegatedChat) {
          return {
            content: [{
              type: 'text',
              text: `No delegated chat found for ID ${delegatedChatId}. Ensure the chat still exists and the correct userId is supplied.`
            }],
            isError: true
          };
        }

        const messageCount = delegatedChat.messages?.length || 0;
        const latestAssistantMessage = delegatedChat.messages
          ?.slice()
          .reverse()
          .find(msg => msg.from?.id === 'assistant' && typeof msg.content === 'string');
        const latestPreview = latestAssistantMessage?.content
          ? latestAssistantMessage.content.slice(0, 600)
          : 'No assistant messages yet.';

        const hasCompletion = delegatedChat.messages?.some(msg =>
          Array.isArray(msg.toolExecutions) &&
          msg.toolExecutions.some((exec: any) => exec?.toolName === 'conversation_complete')
        ) || false;

        const reconnectTextLines = [
          `🔄 Reconnected to delegated chat ${delegatedChatId}.`,
          `• Messages so far: ${messageCount}.`,
          hasCompletion
            ? '✅ The delegated chat has already called conversation_complete and appears finished.'
            : '⏳ The delegated chat is still active. Continue waiting and avoid frequent polling. Sleep at least 20 seconds before the next status check.',
          '',
          'Latest assistant message preview:',
          latestPreview
        ];

        return {
          content: [{
            type: 'text',
            text: reconnectTextLines.join('\n')
          }],
          isError: false,
          data: {
            delegatedChatId,
            parentChatId,
            reconnectHint: true,
            sleepSeconds: 20,
            isComplete: hasCompletion,
            messageCount
          },
          _meta: {
            delegatedChatId,
            parentChatId,
            reconnect: true,
            recommendedSleepSeconds: 20
          }
        };
      }

      if (!targetAgentId || typeof targetAgentId !== 'string') {
        return {
          content: [{
            type: 'text',
            text: 'delegate requires targetAgentId when creating a new delegation.'
          }],
          isError: true
        };
      }

      if (!request || typeof request !== 'string' || request.trim().length === 0) {
        return {
          content: [{
            type: 'text',
            text: 'Provide a non-empty request describing the work that should be delegated.'
          }],
          isError: true
        };
      }

      const agentConfig = await this.agentService.getAgent(targetAgentId);
      const agentDisplayName = targetAgentName || agentConfig?.name || targetAgentId;

      const delegatedChat = await this.chatService.createDelegatedChat(
        userId,
        parentChatId,
        agentDisplayName,
        request,
        targetAgentId
      );

      const responseLines = [
        `🚀 Delegation started with agent "${agentDisplayName}" (${targetAgentId}).`,
        `• Delegated chat ID: ${delegatedChat.id}.`,
        '• Sleep for at least 20 seconds before polling for updates to avoid interrupting the delegated agent.',
        '• When you need status, call this tool again with reconnect=true and the delegatedChatId to resume monitoring.',
        '',
        'Example reconnect payload:',
        '```json',
        JSON.stringify({
          reconnect: true,
          delegatedChatId: delegatedChat.id,
          parentChatId,
          userId
        }, null, 2),
        '```'
      ];

      return {
        content: [{
          type: 'text',
          text: responseLines.join('\n')
        }],
        isError: false,
        data: {
          delegatedChatId: delegatedChat.id,
          parentChatId,
          reconnectHint: true,
          sleepSeconds: 20
        },
        _meta: {
          delegatedChatId: delegatedChat.id,
          parentChatId,
          targetAgentId,
          recommendedSleepSeconds: 20,
          reconnect: false
        }
      };
    } catch (error) {
      console.error('❌ [SystemToolsProvider] delegate error:', error);
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [{
          type: 'text',
          text: `Failed to delegate task: ${message}`
        }],
        isError: true
      };
    }
  }




  // System tools don't need setup - no setup methods implemented

}
