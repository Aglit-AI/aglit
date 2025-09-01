import { ToolProvider, ExtendedTool } from '../../types/tools.js';
import { UserConnection } from '../../types/auth.js';

export class SystemToolsProvider implements ToolProvider {
  name = 'System';
  requiresAuth = false;
  authProviderId = '';

  getTools(): ExtendedTool[] {
    return [
      {
        name: 'conversation_complete',
        description: 'Indicate that the conversation is complete and no further responses are needed. Use this when you have fully addressed the user\'s request and the conversation can naturally end.',
        category: 'system',
        providerId: 'system',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            summary: {
              type: 'string',
              description: 'A brief summary of what was accomplished in this conversation'
            },
            reason: {
              type: 'string',
              description: 'Optional reason why the conversation is being marked as complete'
            }
          },
          required: ['summary']
        }
      },
      {
        name: 'prompt_user',
        description: 'Ask the user for clarification or additional information. CRITICAL: Only use this when you are 100% certain that ALL available tools have been considered and are completely insufficient to solve the task. This tool should be a last resort when no other tool can provide the needed information. The response will appear as regular text, not a tool execution.',
        category: 'system',
        providerId: 'system',
        requiresAuth: false,
        inputSchema: {
          type: 'object',
          properties: {
            question: {
              type: 'string',
              description: 'The question or prompt to ask the user'
            },
            context: {
              type: 'string',
              description: 'Additional context about why user input is needed'
            },
            reason: {
              type: 'string',
              description: 'Detailed explanation of why ALL existing tools are insufficient for this specific task'
            }
          },
          required: ['question', 'reason']
        }
      }
    ];
  }

  async executeTool(toolName: string, args: Record<string, any>, userConnection?: UserConnection): Promise<any> {
    switch (toolName) {
      case 'conversation_complete':
        return {
          success: true,
          message: 'Conversation marked as complete',
          summary: args.summary || 'Task completed',
          reason: args.reason || 'User request fulfilled',
          conversationComplete: true
        };
      case 'prompt_user':
        return {
          success: true,
          message: 'User input requested',
          question: args.question,
          context: args.context,
          reason: args.reason,
          conversationComplete: true, // Stop the conversation so user can respond
          userPrompt: true
        };
      default:
        throw new Error(`Unknown tool: ${toolName}`);
    }
  }
}