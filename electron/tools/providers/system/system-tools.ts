import { CallToolResult, TextContent } from '../../../../shared/types/api.js';
import { UserConnection } from '../../types/auth.js';
import { ExtendedTool, ToolProvider } from '../../types/tools.js';
import { ToolExecutionContext } from '../../tool-registry.js';
import { ModelManagementService } from '../../../routers/services/model-management-service.js';
import { ContextManager } from '../../../services/context-manager.js';
import { ChatService } from '../../../services/chat-service.js';
import { ToolRegistry } from '../../tool-registry.js';

export class SystemToolsProvider extends ToolProvider {
  name = 'System';
  requiresAuth = false;
  authProviderId = '';

  private modelManagementService = new ModelManagementService();
  private contextManager = new ContextManager();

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
      //     'DELEGATE ONE FILE AT A TIME - Create a focused agent to process exactly ONE file. Use this after finding files with google_drive_list to process each file individually.\n\nRULE: Each delegation = ONE file only\n\nWHEN TO DELEGATE:\n- After using google_drive_list to find files\n- When you have multiple files to process from the search results\n- Delegate each file ID individually to separate agents\n- Each agent processes exactly 1 file and returns extracted data\n\nEXAMPLE WORKFLOW:\n1. Use google_drive_list to find documents\n2. Delegate file abc123: "Process file abc123 and extract relevant information"\n3. Delegate file def456: "Process file def456 and extract relevant information"\n4. Delegate file ghi789: "Process file ghi789 and extract relevant information"\n5. Continue for each file from the search results\n6. After all delegations complete, create summary\n\nALWAYS include the specific file ID in the request.',
      //   category: 'system',
      //   providerId: 'system',
      //   requiresAuth: false,
      //   inputSchema: {
      //     type: 'object',
      //     properties: {
      //       name: {
      //         type: 'string',
      //         description: 'A descriptive name for the delegated agent (e.g., "Document Processor for file abc123")',
      //       },
      //       request: {
      //         type: 'string',
      //         description: 'The specific, focused task with file IDs included. Example: "Read file ID abc123 and extract the key information needed"',
      //       }
      //     },
      //     required: ['name', 'request'],
      //   },
      // },
      // {
      //   id: 'cite_document',
      //   name: 'Cite Document Content',
      //   description: 'Create proper citations for specific content within a document using coordinate mapping and provenance information. Use this when you need to cite specific quotes, data, or sections from documents with verifiable source locations.',
      //   category: 'citation',
      //   providerId: 'system',
      //   requiresAuth: false,
      //   inputSchema: {
      //     type: 'object',
      //     properties: {
      //       content: {
      //         type: 'string',
      //         description: 'The specific text content to cite from the document'
      //       },
      //       sourceDocument: {
      //         type: 'string',
      //         description: 'Name or identifier of the source document'
      //       },
      //       pageNumber: {
      //         type: 'number',
      //         description: 'Page number where the content is located (if known)'
      //       },
      //       coordinates: {
      //         type: 'object',
      //         description: 'Bounding box coordinates of the content in the original document',
      //         properties: {
      //           x1: { type: 'number' },
      //           y1: { type: 'number' },
      //           x2: { type: 'number' },
      //           y2: { type: 'number' },
      //           coordinate_system: { type: 'string' }
      //         }
      //       },
      //       contextBefore: {
      //         type: 'string',
      //         description: 'Text that appears before the cited content for context'
      //       },
      //       contextAfter: {
      //         type: 'string',
      //         description: 'Text that appears after the cited content for context'
      //       },
      //       citationStyle: {
      //         type: 'string',
      //         description: 'Citation style to use (academic, legal, apa, mla, etc.)',
      //         enum: ['academic', 'legal', 'apa', 'mla', 'chicago', 'simple']
      //       }
      //     },
      //     required: ['content', 'sourceDocument']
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
        // Handle delegation completion - merge results back to parent
        if (context?.chat?.delegationLevel && context.chat.delegationLevel > 0 && context.chat.parentChatId) {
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
      // case 'delegate': {
      //   return await this.handleDelegate(args, context);
      // }
      case 'cite_document': {
        const result = {
          citation: this.formatCitation(args),
          sourceVerification: this.createSourceVerification(args),
          formatted: this.formatCitationResponse(args)
        };
        return this.createSuccessResult(result, context);
      }

      default:
        return this.createErrorResult(`Unknown tool: ${toolName}`);
    }
  }

  private formatCitation(args: any): string {
    const style = args.citationStyle || 'academic';
    const content = args.content;
    const source = args.sourceDocument;
    const page = args.pageNumber;
    const coords = args.coordinates;

    switch (style) {
      case 'legal':
        const coordStr = coords ? ` [Coords: (${coords.x1},${coords.y1})-(${coords.x2},${coords.y2})]` : '';
        return `"${content}" (${source}${page ? `, p. ${page}` : ''}${coordStr})`;

      case 'apa':
        return `"${content}" (${source}${page ? `, p. ${page}` : ''})`;

      case 'mla':
        return `"${content}" (${source}${page ? ` ${page}` : ''})`;

      case 'academic':
      default:
        const location = page ? ` p.${page}` : '';
        const coordinates = coords ? ` [${coords.x1},${coords.y1}-${coords.x2},${coords.y2}]` : '';
        return `"${content}" (${source}${location}${coordinates})`;
    }
  }

  private createSourceVerification(args: any): any {
    return {
      content: args.content,
      source: args.sourceDocument,
      page: args.pageNumber,
      coordinates: args.coordinates,
      contextBefore: args.contextBefore,
      contextAfter: args.contextAfter,
      verifiable: !!(args.coordinates || args.pageNumber),
      timestamp: new Date().toISOString()
    };
  }

  private formatCitationResponse(args: any): string {
    let response = `# 📝 Document Citation\n\n`;

    // Citation
    response += `## Citation\n`;
    response += `${this.formatCitation(args)}\n\n`;

    // Source verification details
    response += `## 🔍 Source Verification\n\n`;
    response += `| Property | Value |\n`;
    response += `|----------|-------|\n`;
    response += `| **Document** | ${args.sourceDocument} |\n`;

    if (args.pageNumber) {
      response += `| **Page** | ${args.pageNumber} |\n`;
    }

    if (args.coordinates) {
      response += `| **Coordinates** | (${args.coordinates.x1},${args.coordinates.y1}) to (${args.coordinates.x2},${args.coordinates.y2}) |\n`;
      response += `| **Coordinate System** | ${args.coordinates.coordinate_system || 'top_left'} |\n`;
    }

    response += `| **Citation Style** | ${args.citationStyle || 'academic'} |\n`;
    response += `\n`;

    // Context
    if (args.contextBefore || args.contextAfter) {
      response += `## 📖 Context\n\n`;

      if (args.contextBefore) {
        response += `**Before:** "${args.contextBefore}"\n\n`;
      }

      response += `**Cited Content:** "${args.content}"\n\n`;

      if (args.contextAfter) {
        response += `**After:** "${args.contextAfter}"\n\n`;
      }
    }

    // Verification status
    const isVerifiable = !!(args.coordinates || args.pageNumber);
    response += `## ✅ Verification Status\n\n`;
    response += isVerifiable
      ? `This citation is **verifiable** with ${args.coordinates ? 'coordinate mapping' : 'page reference'}.`
      : `This citation has **limited verification** - no coordinates or page number provided.`;

    return response;
  }

  private async handleDelegatedCompletion(args: any, context: ToolExecutionContext): Promise<CallToolResult> {
    const { summary, reason } = args;

    console.log('🔄 [DELEGATED COMPLETION] Merging results back to parent:', {
      summary,
      delegationLevel: context.chat?.delegationLevel,
      parentChatId: context.chat?.parentChatId
    });

    try {
      // Import ChatService to merge results
      const { ChatService } = await import('../../../services/chat-service.js');
      const chatService = new ChatService();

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
      // Import ChatService to send message to parent
      const { ChatService } = await import('../../../services/chat-service.js');
      const chatService = new ChatService();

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
    const { name, request } = args;

    console.log('🔄 [DELEGATE] Creating delegated chat:', { name, request });

    if (!context?.chat) {
      return this.createErrorResult('No chat context available for delegation');
    }

    // Check delegation level limits
    const currentLevel = context.chat.delegationLevel || 0;
    if (currentLevel >= 3) {
      return this.createErrorResult('Maximum delegation level (3) reached. Cannot delegate further.');
    }

    // Validate request contains specific details
    if (!request || request.trim().length === 0) {
      return this.createErrorResult('Request must contain specific task details and file IDs');
    }

    try {
      // Import required services
      const { ChatService } = await import('../../../services/chat-service.js');
      const { AgentChatService } = await import('../../../routers/services/agent-chat-service.js');

      const chatService = new ChatService();

      // Create delegated chat using the proper delegation method
      const delegatedChat = await chatService.createDelegatedChat(
        context.userId || 'default-user',
        context.chatId || context.chat.id, // parent chat ID
        name, // agent name 
        request, // delegated request
        'executive-assistant-default' // agent ID
      );

      console.log(`🔄 [DELEGATE] Created delegated chat ${delegatedChat.id} - processing automatically`);

      // Just return the essential message - nothing else
      const message = `✅ Delegated task "${name}" to specialized agent - processing in background. Results will be merged back when complete.`;

      // Create success result with structured content containing only the message string
      const content: TextContent = {
        type: 'text',
        text: message
      };

      return {
        content: [content],
        isError: false,
        _meta: {
          toolName: 'delegate',
          // Store technical details in meta, not in main content
          delegatedChatId: delegatedChat.id,
          delegationLevel: currentLevel + 1,
          parentChatId: context.chatId || context.chat.id,
          structuredContent: message // Move structured content to meta
          // Don't pass context variables to prevent bloating delegated chats
        }
      };

    } catch (error) {
      console.error('🔄 [DELEGATE] Delegation failed:', error);
      return this.createErrorResult(`Failed to delegate task: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }



}
