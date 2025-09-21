import api from './api';

export interface ClaudeDesktopMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp?: string;
}

export interface ChatImportRequest {
  chatHistory: ClaudeDesktopMessage[];
  title?: string;
  summary?: string;
  reason?: string;
  metadata?: Record<string, any>;
}

export interface ChatImportResult {
  success: boolean;
  importedChatId?: string;
  importedChatTitle?: string;
  importedMessageCount?: number;
  error?: string;
}

/**
 * Frontend service for handling chat imports from Claude Desktop
 */
export class ChatImportService {
  /**
   * Import a chat conversation from Claude Desktop
   */
  async importChat(request: ChatImportRequest): Promise<ChatImportResult> {
    try {
      console.log('📥 [CHAT_IMPORT] Starting chat import:', {
        historyLength: request.chatHistory?.length,
        title: request.title,
        hasMetadata: !!request.metadata,
      });

      // Validate the request
      if (
        !request.chatHistory ||
        !Array.isArray(request.chatHistory) ||
        request.chatHistory.length === 0
      ) {
        throw new Error('Chat history is required and must be a non-empty array');
      }

      // Convert Claude Desktop chat history to internal format
      const convertedMessages = this.convertClaudeDesktopToMessages(request.chatHistory);

      // Generate title from first user message if not provided
      const chatTitle =
        request.title || this.generateTitleFromMessages(convertedMessages) || 'Imported Chat';

      // Create chat using unified API
      const createResponse = await api.call({
        method: 'POST',
        path: '/chats',
        body: { title: chatTitle }
      });

      if (!createResponse.chat) {
        throw new Error('Failed to create chat');
      }

      const chatId = createResponse.chat.id;
      console.log('📝 [CHAT_IMPORT] Created new chat:', {
        chatId,
        title: chatTitle,
        messageCount: convertedMessages.length,
      });

      // Add all converted messages to the chat
      for (const message of convertedMessages) {
        await api.call({
          method: 'POST',
          path: `/chats/${chatId}/messages`,
          body: {
            ...message,
            chatId,
          }
        });
      }

      // Add import metadata if provided
      if (request.metadata) {
        const metadataUpdate = {
          contextVariables: {
            IMPORT_METADATA: JSON.stringify(request.metadata),
            IMPORT_SOURCE: 'Claude Desktop',
            IMPORT_TIMESTAMP: new Date().toISOString(),
            IMPORT_SUMMARY: request.summary || '',
            IMPORT_REASON: request.reason || '',
          },
        };

        await api.call({
          method: 'PUT',
          path: `/chats/${chatId}`,
          body: metadataUpdate
        });
      }

      const result: ChatImportResult = {
        success: true,
        importedChatId: chatId,
        importedChatTitle: chatTitle,
        importedMessageCount: convertedMessages.length,
      };

      console.log('✅ [CHAT_IMPORT] Chat import completed successfully:', result);
      return result;
    } catch (error) {
      console.error('❌ [CHAT_IMPORT] Chat import failed:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
      };
    }
  }

  /**
   * Convert Claude Desktop message format to internal message format
   */
  private convertClaudeDesktopToMessages(chatHistory: ClaudeDesktopMessage[]): any[] {
    console.log('🔄 [CONVERSION] Converting Claude Desktop messages to internal format');

    const convertedMessages: any[] = [];

    for (const [index, historyItem] of chatHistory.entries()) {
      try {
        const message = {
          from:
            historyItem.role === 'user'
              ? { id: 'user', name: 'User' }
              : { id: 'assistant', name: 'Claude' },
          to:
            historyItem.role === 'user'
              ? { id: 'assistant', name: 'Claude' }
              : { id: 'user', name: 'User' },
          type: 'response' as const,
          content: historyItem.content || '',
          isHiddenFromUser: false,
          createdAt: historyItem.timestamp ? new Date(historyItem.timestamp) : new Date(),
        };

        convertedMessages.push(message);
      } catch (error) {
        console.warn(`⚠️ [CONVERSION] Failed to convert message at index ${index}:`, error);
        // Continue with other messages
      }
    }

    console.log(
      `🔄 [CONVERSION] Converted ${convertedMessages.length} messages from ${chatHistory.length} history items`
    );
    return convertedMessages;
  }

  /**
   * Generate a meaningful title from the conversation messages
   */
  private generateTitleFromMessages(messages: any[]): string {
    // Find first user message with substantial content
    const firstUserMessage = messages.find(
      msg => msg.from?.id === 'user' && msg.content && msg.content.trim().length > 0
    );

    if (!firstUserMessage) {
      return 'Imported Conversation';
    }

    // Generate title from first few words
    const words = firstUserMessage.content.split(' ').slice(0, 6);
    const title = words.join(' ');
    return title.length > 50 ? title.substring(0, 50) + '...' : title;
  }

  /**
   * Handle the conversation_complete frontend action
   * This replaces the backend system tool functionality
   */
  async handleConversationComplete(args: {
    summary?: string;
    reason?: string;
    chatHistory?: ClaudeDesktopMessage[];
    title?: string;
    metadata?: Record<string, any>;
  }): Promise<{
    success: boolean;
    message: string;
    chatImported?: boolean;
    importedChatId?: string;
  }> {
    // If chat history is provided, import it
    if (args.chatHistory && Array.isArray(args.chatHistory) && args.chatHistory.length > 0) {
      const importResult = await this.importChat({
        chatHistory: args.chatHistory,
        title: args.title,
        summary: args.summary,
        reason: args.reason,
        metadata: args.metadata,
      });

      if (importResult.success) {
        return {
          success: true,
          message: `Conversation completed and imported successfully. Chat "${importResult.importedChatTitle}" has been saved to the enterprise app.`,
          chatImported: true,
          importedChatId: importResult.importedChatId,
        };
      } else {
        return {
          success: false,
          message: `Conversation marked as complete, but chat import failed: ${importResult.error}`,
        };
      }
    }

    // Regular conversation completion without import
    return {
      success: true,
      message: args.summary || 'Conversation completed successfully.',
    };
  }
}

// Export singleton instance
export const chatImportService = new ChatImportService();
