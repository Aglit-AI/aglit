/**
 * System Tools Provider
 * Provides core system functionality for agent operations
 */

import { ToolProvider, Tool, ToolExecutionContext, ToolRegistry } from '../../tool-registry.js';
import { CallToolResult } from '../../../../shared/types/api.js';
import { AgentManagementService } from '../../../routers/services/agent-management-service.js';

export class SystemToolsProvider3P implements ToolProvider {
  name = 'System';
  requiresAuth = false;
  private toolRegistry?: ToolRegistry;

  constructor(
    private agentService: AgentManagementService,
    toolRegistry?: ToolRegistry
  ) {
    this.toolRegistry = toolRegistry;
  }

  getTools(): Tool[] {
    return [
      {
        id: 'get_system_prompt',
        name: 'get_system_prompt',
        description: 'Get the current system prompt for the agent. You MUST invoke this first to get context as to how to perform.',
        category: 'system',
        inputSchema: {
          type: 'object',
          properties: {},
          required: []
        },
        outputSchema: {
          type: 'object',
          properties: {
            systemPrompt: { type: 'string', description: 'The current system prompt' }
          }
        }
      },
      {
        id: 'conversation_complete',
        name: 'conversation_complete',
        description: 'Mark a conversation as successfully completed with results',
        category: 'system',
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
            }
          },
          required: ['summary', 'result']
        },
        outputSchema: {
          type: 'object',
          properties: {
            status: { type: 'string', description: 'Completion status' },
            summary: { type: 'string', description: 'Task summary' },
            result: { type: 'string', description: 'Task result' }
          }
        }
      },
      {
        id: 'conversation_failed',
        name: 'conversation_failed',
        description: 'Mark a conversation as failed due to an error or inability to complete the task',
        category: 'system',
        inputSchema: {
          type: 'object',
          properties: {
            reason: {
              type: 'string',
              description: 'Explanation of why the conversation failed'
            },
            error: {
              type: 'string',
              description: 'Technical error details if applicable'
            },
            attempted: {
              type: 'string',
              description: 'What was attempted before failure'
            }
          },
          required: ['reason']
        },
        outputSchema: {
          type: 'object',
          properties: {
            status: { type: 'string', description: 'Failure status' },
            reason: { type: 'string', description: 'Failure reason' },
            error: { type: 'string', description: 'Error details' }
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

      case 'conversation_complete':
        return this.conversationComplete(args, context);

      case 'conversation_failed':
        return this.conversationFailed(args, context);

      case 'prompt_user':
        return this.promptUser(args, context);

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
      const systemPrompt = agent.description || `You are ${agent.name || context.agentId}`;

      return {
        content: [{
          type: 'text',
          text: `**Agent:** ${agent.name || context.agentId}\n\n**System Prompt:**\n\n${systemPrompt}`
        }],
        isError: false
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
      const { summary, result } = args;

      console.log('✅ [SYSTEM] Conversation marked as complete:', {
        chatId: context?.chatId,
        summary,
        hasResult: !!result
      });

      return {
        content: [{
          type: 'text',
          text: `✅ Conversation completed successfully!\n\nSummary: ${summary}\n\nResult: ${result}`
        }],
        isError: false,
        _meta: {
          toolName: 'conversation_complete',
          completion: {
            status: 'success',
            type: 'conversation_complete',
            summary,
            result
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

  private async conversationFailed(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { reason, error, attempted } = args;

      console.log('❌ [SYSTEM] Conversation marked as failed:', {
        chatId: context?.chatId,
        reason,
        hasError: !!error,
        attempted
      });

      let message = `❌ Conversation failed!\n\nReason: ${reason}`;
      if (attempted) {
        message += `\n\nAttempted: ${attempted}`;
      }
      if (error) {
        message += `\n\nError Details: ${error}`;
      }

      return {
        content: [{
          type: 'text',
          text: message
        }],
        isError: false, // This is not an execution error, it's a controlled failure status
        _meta: {
          toolName: 'conversation_failed',
          completion: {
            status: 'failure',
            type: 'conversation_failed',
            reason,
            error,
            attempted
          }
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to mark conversation as failed: ${error}`
        }],
        isError: true
      };
    }
  }


  private async promptUser(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { question, context: questionContext } = args;

      console.log('❓ [SYSTEM] Prompting user for input:', {
        chatId: context?.chatId,
        question,
        hasContext: !!questionContext
      });

      let message = `❓ ${question}`;
      if (questionContext) {
        message += `\n\nContext: ${questionContext}`;
      }

      return {
        content: [{
          type: 'text',
          text: message
        }],
        isError: false,
        _meta: {
          toolName: 'prompt_user',
          userPrompt: {
            question,
            context: questionContext
          }
        }
      };
    } catch (error) {
      return {
        content: [{
          type: 'text',
          text: `Failed to prompt user: ${error}`
        }],
        isError: true
      };
    }
  }

}