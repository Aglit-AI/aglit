import { CallToolResult, TextContent } from '../../../../shared/types/api.js';
import { UserConnection } from '../../types/auth.js';
import { ExtendedTool, ToolProvider } from '../../types/tools.js';
import { ToolExecutionContext } from '../../tool-registry.js';
import { ChatService } from '../../../services/chat-service.js';

export class SystemToolsProvider extends ToolProvider {
  name = 'System';
  requiresAuth = false;
  authProviderId = '';

  private chatService: ChatService;

  constructor(chatService?: ChatService) {
    super();
    // Use the shared ChatService passed in from the app to ensure events reach SSE listeners
    this.chatService = chatService || new ChatService();
  }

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
      // {
      //   id: 'delegate',
      //   name: 'delegate',
      //   description:
      //     'Always use delegate when the task can be broken down into smaller subtasks. Provide one instruction string for the specific subtask.',
      //   category: 'system',
      //   providerId: 'system',
      //   requiresAuth: false,
      //   inputSchema: {
      //     type: 'object',
      //     properties: {
      //       instruction: {
      //         type: 'string',
      //         description: 'The single instruction to send (i.e. extract name and email from file y)',
      //       },
      //     },
      //     required: ['instruction'],
      //   },
      // },
    ];
  }

  /**
   * Helper to create MCP success response
   */
  private createSuccessResult(data: any, context?: ToolExecutionContext): CallToolResult {
    const content: TextContent = {
      type: 'text',
      text: JSON.stringify(data)
    };

    return {
      content: [content],
      isError: false,
      _meta: {
        contextVariables: context?.chat?.contextVariables,
        contextVectorSets: context?.chat?.contextVectorSets
      }
    };
  }

  /**
   * Helper to create MCP error response
   */
  private createErrorResult(error: string, meta?: any): CallToolResult {
    const content: TextContent = {
      type: 'text',
      text: error
    };

    return {
      content: [content],
      isError: true,
      _meta: meta
    };
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    userConnection?: UserConnection,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (toolName) {
      case 'conversation_complete': {
        // Debug logging for delegation detection
        console.log('🔍 [CONVERSATION_COMPLETE] Debug context:', {
          hasContext: !!context,
          hasChat: !!context?.chat,
          chatId: context?.chatId,
          delegationLevel: context?.chat?.delegationLevel,
          parentChatId: context?.chat?.parentChatId,
          chatTitle: context?.chat?.title,
          contextKeys: context ? Object.keys(context) : [],
          chatKeys: context?.chat ? Object.keys(context.chat) : []
        });

        // Handle delegation completion - merge results back to parent
        if (context?.chat?.delegationLevel && context.chat.delegationLevel > 0 && context.chat.parentChatId) {
          console.log('✅ [CONVERSATION_COMPLETE] Detected delegated chat - routing to handleDelegatedCompletion');
          return await this.handleDelegatedCompletion(args, context);
        }

        // Normal conversation completion for root-level chats
        const result = {
          summary: args.summary || 'Task completed',
          reason: args.reason || 'User request fulfilled',
          conversationComplete: true,
        };
        return this.createSuccessResult(result, context);
      }
      case 'prompt_user': {
        // Handle delegation routing - if this is a delegated chat, route to parent agent
        if (context?.chat?.delegationLevel && context.chat.delegationLevel > 0 && context.chat.parentChatId) {
          return await this.handleDelegatedPromptUser(args, context);
        }

        // Normal prompt_user behavior for root-level chats
        const result = {
          question: args.question,
          context: args.context,
          reason: args.reason,
          conversationComplete: true,
          userPrompt: true,
        };
        return this.createSuccessResult(result, context);
      }
      case 'delegate': {
        return await this.handleDelegate(args, context);
      }


      default:
        return this.createErrorResult(`Unknown tool: ${toolName}`);
    }
  }

  // Removed legacy citation helpers (formatCitation, createSourceVerification, formatCitationResponse)

  private async handleDelegatedCompletion(args: any, context: ToolExecutionContext): Promise<CallToolResult> {
    const { summary, reason } = args;

    console.log('🔄 [DELEGATED COMPLETION] Merging results back to parent:', {
      summary,
      delegationLevel: context.chat?.delegationLevel,
      parentChatId: context.chat?.parentChatId
    });

    try {
      const chatService = this.chatService;

      if (!context.chat?.parentChatId || !context.chatId) {
        return this.createErrorResult('No parent chat found for delegation completion');
      }

      // Get all messages from the delegated chat to create a summary
      const delegatedChat = context.chat;
      const delegatedAgentName = delegatedChat?.title?.replace('[DELEGATED] ', '') || 'Delegated Agent';

      // Collect key information from the delegated chat
      const delegatedMessages = delegatedChat.messages || [];
      const lastAssistantMessage = delegatedMessages
        .filter((m: any) => m.from?.id !== 'user')
        .pop();

      // Create comprehensive result summary
      const fullResult = `${summary || 'Task completed successfully'}

${reason ? `**Completion Reason:** ${reason}` : ''}

${lastAssistantMessage?.content ? `**Final Response:** ${lastAssistantMessage.content}` : ''}

**Delegated Agent:** ${delegatedAgentName}
**Task Completed At:** ${new Date().toISOString()}`;

      // Use ChatService to merge the result back to parent
      await chatService.mergeDelegatedResult(
        context.userId || 'default-user',
        context.chat.parentChatId,
        context.chatId,
        fullResult
      );

      const result = {
        summary,
        reason,
        delegatedCompletion: true,
        parentChatId: context.chat.parentChatId,
        message: `Task completed successfully. Results have been merged back to the parent conversation.`,
        conversationComplete: true,
      };

      return this.createSuccessResult(result, context);

    } catch (error) {
      console.error('🔄 [DELEGATED COMPLETION] Failed to merge results:', error);
      return this.createErrorResult(`Failed to merge delegation results: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  private async handleDelegatedPromptUser(args: any, context: ToolExecutionContext): Promise<CallToolResult> {
    const { question, context: argContext, reason } = args;

    console.log('🔄 [DELEGATED PROMPT] Routing prompt to parent agent:', {
      question,
      delegationLevel: context.chat?.delegationLevel,
      parentChatId: context.chat?.parentChatId
    });

    try {
      const chatService = this.chatService;

      if (!context.chat?.parentChatId) {
        return this.createErrorResult('No parent chat found for delegation routing');
      }

      // Get the current delegated chat title for context
      const delegatedChat = context.chat;
      const delegatedAgentName = delegatedChat?.title?.replace('[DELEGATED] ', '') || 'Delegated Agent';

      // Create a clarification message for the parent chat
      const clarificationMessage = `**Clarification Request from ${delegatedAgentName}:**

${question}

${argContext ? `**Context:** ${argContext}` : ''}
${reason ? `**Reason:** ${reason}` : ''}

*This is a request for clarification from a delegated agent. Please provide guidance.*`;

      // Add message to parent chat
      const parentMessage = {
        chatId: context.chat.parentChatId,
        from: { id: 'assistant', name: 'Delegated Agent' },
        to: { id: 'user', name: 'User' },
        type: 'system' as const,
        content: clarificationMessage,
        isHiddenFromUser: false,
      };

      await chatService.addMessage(context.userId || 'default-user', context.chat.parentChatId, parentMessage);

      // Pause the delegated chat until clarification is received
      const result = {
        question,
        context: argContext,
        reason,
        delegatedClarification: true,
        parentChatId: context.chat.parentChatId,
        message: 'Clarification request sent to parent agent. Waiting for response...',
        conversationComplete: true, // Pause this conversation
      };

      return this.createSuccessResult(result, context);

    } catch (error) {
      console.error('🔄 [DELEGATED PROMPT] Failed to route to parent:', error);
      return this.createErrorResult(`Failed to route clarification to parent agent: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  private async handleDelegate(args: any, context?: ToolExecutionContext): Promise<CallToolResult> {
    const { instruction } = args;

    console.log('🔄 [DELEGATE] Creating delegated chat with instruction:', { instruction });

    if (!context?.chat) {
      return this.createErrorResult('No chat context available for delegation');
    }

    // Check delegation level limits
    const currentLevel = context.chat.delegationLevel || 0;
    if (currentLevel >= 3) {
      return this.createErrorResult('Maximum delegation level (3) reached. Cannot delegate further.');
    }

    // Validate instruction
    if (!instruction || String(instruction).trim().length === 0) {
      return this.createErrorResult('Instruction is required');
    }

    try {
      // Use shared chat service for delegated chat creation so UI receives events
      const chatService = this.chatService;

      // Derive a short agent name from the instruction
      const agentName = (String(instruction).trim().split('\n')[0] || 'Delegated Task').slice(0, 60);

      // Create delegated chat using the proper delegation method
      const delegatedChat = await chatService.createDelegatedChat(
        context.userId || 'default-user',
        context.chatId || context.chat.id, // parent chat ID
        agentName, // agent name
        String(instruction), // delegated instruction (message)
        'executive-assistant-default' // agent ID
      );

      console.log(`🔄 [DELEGATE] Created delegated chat ${delegatedChat.id} - will wait for completion or prompt_user`);

      // Wait for delegated chat to either complete (conversation_complete) or prompt_user
      const userId = context.userId || 'default-user';
      const parentChatId = context.chatId || context.chat.id;

      const waitForOutcome = async (): Promise<{ outcome: 'completed' | 'prompt_user'; data?: any }> => {
        return new Promise(resolve => {
          const listener = (event: any) => {
            try {
              // We only care about message additions in the delegated chat
              if (event?.type !== 'message_added') return;
              const msg = event?.data?.message;
              if (!msg || msg.chatId !== delegatedChat.id) return;
              if (msg.type !== 'tool') return;
              try {
                const parsed = JSON.parse(msg.content);
                const toolName = parsed?.toolName;
                if (toolName === 'conversation_complete') {
                  chatService.removeChatUpdateListener(listener);
                  return resolve({ outcome: 'completed', data: parsed?.result });
                }
                if (toolName === 'prompt_user') {
                  chatService.removeChatUpdateListener(listener);
                  return resolve({ outcome: 'prompt_user', data: parsed?.result });
                }
              } catch { }
            } catch { }
          };

          chatService.addChatUpdateListener(listener);
        });
      };

      const outcome = await waitForOutcome();
      const baseMsg = `✅ Delegated task created (chat ${delegatedChat.id}).`;
      const textMsg = outcome.outcome === 'completed'
        ? `${baseMsg} Delegated chat completed.`
        : `${baseMsg} Delegated chat requested clarification from the parent.`;

      const content: TextContent = { type: 'text', text: textMsg };
      return {
        content: [content],
        isError: false,
        _meta: {
          toolName: 'delegate',
          delegatedChatId: delegatedChat.id,
          delegationLevel: currentLevel + 1,
          parentChatId,
          outcome: outcome.outcome,
        }
      };

    } catch (error) {
      console.error('🔄 [DELEGATE] Delegation failed:', error);
      return this.createErrorResult(`Failed to delegate task: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }



}
