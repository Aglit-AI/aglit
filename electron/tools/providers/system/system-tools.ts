import { ToolExecutionResponse } from '../../../../shared/types/api.js';
import { UserConnection } from '../../types/auth.js';
import { ExtendedTool, ToolProvider } from '../../types/tools.js';

export class SystemToolsProvider implements ToolProvider {
  name = 'System';
  requiresAuth = false;
  authProviderId = '';

  getTools(): ExtendedTool[] {
    return [
      {
        id: 'conversation_complete',
        name: 'conversation_complete',
        description:
          "Indicate that the conversation is complete and no further responses are needed. Use this when you have fully addressed the user's request and the conversation can naturally end. Make sure to format the response in a clean format for the user to parse. You can use markdown.",
        category: 'system',
        providerId: 'system',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
      {
        id: 'prompt_user',
        name: 'prompt_user',
        description:
          'Ask the user for clarification or additional information. Only use this when you are 100% certain that it is impossible to solve the task with the available tools. Often times, you can get information from the other tools.',
        category: 'system',
        providerId: 'system',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {},
          required: [],
        },
      },
    ];
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: UserConnection
  ): Promise<ToolExecutionResponse> {
    switch (toolName) {
      case 'conversation_complete':
        return {
          success: true,
          data: {
            message: 'Conversation marked as complete',
            summary: args.summary || 'Task completed',
            reason: args.reason || 'User request fulfilled',
            conversationComplete: true,
          },
        };
      case 'prompt_user':
        return {
          success: true,
          data: {
            message: 'User input requested',
            question: args.question,
            context: args.context,
            reason: args.reason,
            conversationComplete: true, // Stop the conversation so user can respond
            userPrompt: true,
          },
        };
      default:
        return {
          success: false,
          error: `Unknown tool: ${toolName}`,
        };
    }
  }
}
