import { inject, injectable } from 'tsyringe';

import { Chat, Message } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';

@injectable()
export class ChatService {
  private chats: Map<string, Chat> = new Map();
  private chatUpdateListeners: ((eventData: any) => void)[] = [];
  private readonly LEGACY_DATABASE = 'legacy-chats';

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    // Load existing chats using async initialization
    void this.loadChats();
  }

  private getChatDatabaseKey(userId: string): string {
    return `${this.LEGACY_DATABASE}/${userId}`;
  }

  private async loadChats(): Promise<void> {
    try {
      // List all user databases
      const allKeys = await this.storageManager.list(this.LEGACY_DATABASE);

      // Extract unique user IDs from the keys
      const userIds = new Set<string>();
      for (const key of allKeys) {
        // Keys are in format: userId/chatId, so extract userId
        const parts = key.split('/');
        if (parts.length > 0) {
          userIds.add(parts[0]);
        }
      }

      let totalChats = 0;
      for (const userId of userIds) {
        try {
          const userChatsDb = this.getChatDatabaseKey(userId);
          const chatIds = await this.storageManager.list(userChatsDb);

          for (const chatId of chatIds) {
            try {
              const chat = await this.storageManager.get<Chat>(userChatsDb, chatId);
              if (!chat) continue;

              // Convert date strings back to Date objects
              chat.createdAt = new Date(chat.createdAt);
              chat.updatedAt = new Date(chat.updatedAt);

              const key = `${userId}:${chat.id}`;

              // Check if this is an orphaned delegated chat
              if (this.isDelegatedChat(chat) && chat.parentChatId) {
                const parentKey = `${chat.userId}:${chat.parentChatId}`;
                // We need to defer this check until after all chats are loaded
                // For now, load it and we'll clean up orphaned ones later
              }

              this.chats.set(key, chat);
              totalChats++;
            } catch (error) {
              console.warn(`Failed to load chat ${chatId} for user ${userId}:`, error);
            }
          }
        } catch (error) {
          console.warn(`Failed to load chats for user ${userId}:`, error);
        }
      }

      console.log(`📚 Loaded ${totalChats} chats from storage`);

      // Clean up any orphaned delegated chats
      this.cleanupOrphanedDelegatedChats();
    } catch (error) {
      console.error('Failed to load chats:', error);
    }
  }

  private isDelegatedChat(chat: Chat): boolean {
    return (chat.title?.startsWith('[DELEGATED]') || false) &&
           (chat.delegationLevel || 0) > 0;
  }

  private cleanupOrphanedDelegatedChats(): void {
    console.log(`🗃️ [CLEANUP] Starting orphaned delegated chat scan (retaining for debugging)...`);
    for (const [, chat] of this.chats.entries()) {
      if (this.isDelegatedChat(chat) && chat.parentChatId) {
        const parentKey = `${chat.userId}:${chat.parentChatId}`;
        const parentExists = this.chats.has(parentKey);
        if (!parentExists) {
          console.warn(`🗃️ [CLEANUP] Orphaned delegated chat retained: ${chat.title} (${chat.id}); parent ${chat.parentChatId} not found`);
        }
      }
    }
    console.log(`🗃️ [CLEANUP] Completed: No delegated chats deleted`);
  }

  private async saveChat(chat: Chat): Promise<void> {
    try {
      // Persist all chats, including delegated chats (useful for debugging)

      const chatToSave = {
        ...chat,
        createdAt: this.ensureDate(chat.createdAt).toISOString(),
        updatedAt: this.ensureDate(chat.updatedAt).toISOString(),
        // Ensure context optimization fields are preserved
        contextVariables: chat.contextVariables || {},
        contextVectorSets: chat.contextVectorSets || {},
      };

      const databaseKey = this.getChatDatabaseKey(chat.userId);
      await this.storageManager.put(databaseKey, chat.id, chatToSave);
    } catch (error) {
      console.error('Failed to save chat:', error);
    }
  }

  private async deleteChatFile(userId: string, chatId: string): Promise<boolean> {
    try {
      const databaseKey = this.getChatDatabaseKey(userId);
      await this.storageManager.delete(databaseKey, chatId);
      return true;
    } catch (error) {
      console.error('Failed to delete chat file:', error);
      return false;
    }
  }

  // Helper method to ensure a value is a Date object
  private ensureDate(value: any): Date {
    if (value instanceof Date) {
      return value;
    }
    if (typeof value === 'string' || typeof value === 'number') {
      const date = new Date(value);
      return isNaN(date.getTime()) ? new Date() : date;
    }
    return new Date();
  }

  // Generate a chat title from the first message
  private generateChatTitle(firstMessage: string): string {
    const words = firstMessage.split(' ').slice(0, 5);
    return words.join(' ') + (firstMessage.split(' ').length > 5 ? '...' : '');
  }

  async getChatsByUserId(userId: string): Promise<Chat[]> {
    return Array.from(this.chats.values())
      .filter(chat => chat.userId === userId)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  async getChat(userId: string, chatId: string): Promise<Chat | null> {
    const key = `${userId}:${chatId}`;
    return this.chats.get(key) || null;
  }

  async createChat(userId: string, title?: string, initialMessage?: string, agentId?: string): Promise<Chat> {
    const chatId = `chat_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const chatTitle =
      title || (initialMessage ? this.generateChatTitle(initialMessage) : 'New Chat');

    const chat: Chat = {
      id: chatId,
      title: chatTitle,
      messages: initialMessage
        ? [
            {
              chatId,
              from: { name: 'User', id: 'user' },
              to: { name: `Assistant`, id: (agentId || 'executive-assistant-default') as any },
              content: initialMessage,
            },
          ]
        : [],
      createdAt: new Date(),
      updatedAt: new Date(),
      userId,
      agentId,
      // Initialize delegation fields
      delegationLevel: 0,
    };

    const key = `${userId}:${chatId}`;
    this.chats.set(key, chat);
    await this.saveChat(chat);

    // Emit chat created event
    this.emitChatUpdate(userId, 'chat_created', chat);

    return chat;
  }

  async updateChat(userId: string, chatId: string, updates: Partial<Chat>): Promise<Chat | null> {
    const key = `${userId}:${chatId}`;
    const chat = this.chats.get(key);

    if (!chat) {
      return null;
    }

    // Ensure dates are properly converted to Date objects
    const processedUpdates = { ...updates };
    if (processedUpdates.createdAt) {
      processedUpdates.createdAt = this.ensureDate(processedUpdates.createdAt);
    }
    if (processedUpdates.updatedAt) {
      processedUpdates.updatedAt = this.ensureDate(processedUpdates.updatedAt);
    }

    const updatedChat = {
      ...chat,
      ...processedUpdates,
      updatedAt: new Date(),
    };

    this.chats.set(key, updatedChat);
    await this.saveChat(updatedChat);

    // Emit chat updated event
    this.emitChatUpdate(userId, 'chat_updated', updatedChat);

    return updatedChat;
  }

  async addMessage(userId: string, chatId: string, message: Message): Promise<Message> {
    const key = `${userId}:${chatId}`;
    const chat = this.chats.get(key);

    if (!chat) {
      throw new Error('Chat not found');
    }

    const messageWithTimestamp = {
      ...message,
      createdAt: new Date(),
    };

    chat.messages.push(messageWithTimestamp);
    chat.updatedAt = new Date();

    // Update chat title if it's still "New Chat" and this is the first user message
    if (chat.title === 'New Chat' && message.from?.id === 'user' && chat.messages.length === 1) {
      chat.title = this.generateChatTitle(message.content);
    }

    this.chats.set(key, chat);
    await this.saveChat(chat);

    // Emit message_added for low-cost listeners, and also emit chat_updated so UIs that don't handle
    // granular events still refresh their in-memory chat state immediately.
    this.emitChatUpdate(userId, 'message_added', { chatId, message: messageWithTimestamp });
    this.emitChatUpdate(userId, 'chat_updated', chat);

    return messageWithTimestamp;
  }

  async updateMessage(
    userId: string,
    chatId: string,
    messageIndex: number,
    updates: Partial<Message>
  ): Promise<Message | null> {
    const key = `${userId}:${chatId}`;
    const chat = this.chats.get(key);

    if (!chat || messageIndex >= chat.messages.length) {
      return null;
    }

    chat.messages[messageIndex] = {
      ...chat.messages[messageIndex],
      ...updates,
    };

    chat.updatedAt = new Date();
    this.chats.set(key, chat);
    await this.saveChat(chat);

    return chat.messages[messageIndex];
  }

  async deleteChat(userId: string, chatId: string): Promise<boolean> {
    const key = `${userId}:${chatId}`;
    const exists = this.chats.has(key);

    if (exists) {
      this.chats.delete(key);
      await this.deleteChatFile(userId, chatId);

      // Emit chat deleted event
      this.emitChatUpdate(userId, 'chat_deleted', { chatId });
    }

    return exists;
  }

  async clearChats(userId: string): Promise<void> {
    // Remove all chats for this user
    const keysToDelete: string[] = [];
    for (const [key, chat] of this.chats.entries()) {
      if (chat.userId === userId) {
        keysToDelete.push(key);
      }
    }

    for (const key of keysToDelete) {
      const chat = this.chats.get(key);
      if (chat) {
        await this.deleteChatFile(chat.userId, chat.id);
      }
      this.chats.delete(key);
    }

    // Emit event to notify all listeners that chats were cleared
    this.emitChatUpdate(userId, 'chats_cleared', { userId });
  }

  // Get chat statistics
  async getChatStats(userId: string): Promise<{
    totalChats: number;
    totalMessages: number;
    averageMessagesPerChat: number;
    oldestChat: Date | null;
    newestChat: Date | null;
  }> {
    const userChats = await this.getChatsByUserId(userId);

    if (userChats.length === 0) {
      return {
        totalChats: 0,
        totalMessages: 0,
        averageMessagesPerChat: 0,
        oldestChat: null,
        newestChat: null,
      };
    }

    const totalMessages = userChats.reduce((sum, chat) => sum + chat.messages.length, 0);
    const dates = userChats.map(chat => chat.createdAt);

    return {
      totalChats: userChats.length,
      totalMessages,
      averageMessagesPerChat: totalMessages / userChats.length,
      oldestChat: new Date(Math.min(...dates.map(d => d.getTime()))),
      newestChat: new Date(Math.max(...dates.map(d => d.getTime()))),
    };
  }

  // Search chats by title or content
  async searchChats(userId: string, query: string): Promise<Chat[]> {
    const userChats = await this.getChatsByUserId(userId);
    const lowerQuery = query.toLowerCase();

    return userChats.filter(
      chat =>
        chat.title.toLowerCase().includes(lowerQuery) ||
        chat.messages.some(msg => msg.content.toLowerCase().includes(lowerQuery))
    );
  }

  // Event listener management for real-time updates
  addChatUpdateListener(listener: (eventData: any) => void): void {
    this.chatUpdateListeners.push(listener);
  }

  removeChatUpdateListener(listener: (eventData: any) => void): void {
    const index = this.chatUpdateListeners.indexOf(listener);
    if (index > -1) {
      this.chatUpdateListeners.splice(index, 1);
    }
  }

  private emitChatUpdate(userId: string, eventType: string, data: any): void {
    const eventData = {
      type: eventType,
      userId,
      timestamp: new Date().toISOString(),
      data
    };

    this.chatUpdateListeners.forEach(listener => {
      try {
        listener(eventData);
      } catch (error) {
        console.error('Error in chat update listener:', error);
      }
    });
  }

  // Delegation-specific methods
  async createDelegatedChat(
    userId: string,
    parentChatId: string,
    agentName: string,
    request: string,
    agentId: string
  ): Promise<Chat> {
    console.log(`🔄 [DELEGATION-CREATE] Starting delegation process:`, {
      userId,
      parentChatId,
      agentName,
      agentId,
      requestLength: request.length,
      requestPreview: request.substring(0, 100) + '...'
    });

    // Get parent chat to inherit context
    const parentChat = await this.getChat(userId, parentChatId);
    if (!parentChat) {
      console.error(`❌ [DELEGATION-ERROR] Parent chat ${parentChatId} not found`);
      throw new Error(`Parent chat ${parentChatId} not found`);
    }

    const currentLevel = parentChat.delegationLevel || 0;
    console.log(`🔍 [DELEGATION-LEVEL] Parent chat level: ${currentLevel}, new level will be: ${currentLevel + 1}`);

    if (currentLevel >= 3) {
      console.error(`🚫 [DELEGATION-LIMIT] Maximum delegation level (3) reached for parent ${parentChatId}`);
      throw new Error('Maximum delegation level (3) reached');
    }

    // Create delegated chat
    console.log(`⚙️ [DELEGATION-CHAT] Creating temporary delegated chat for ${agentName}`);
    const delegatedChat = await this.createChat(
      userId,
      `[DELEGATED] ${agentName}`,
      request,
      agentId
    );

    // Update with delegation properties - start with clean context for focused processing
    console.log(`🔗 [DELEGATION-LINK] Linking delegated chat ${delegatedChat.id} to parent ${parentChatId}`);
    const updatedChat = await this.updateChat(userId, delegatedChat.id, {
      delegationLevel: currentLevel + 1,
      parentChatId: parentChatId,
      contextVariables: {}, // Start with empty context for focused delegation
      contextVectorSets: {} // Start with empty vector sets for focused delegation
    });

    // Emit delegated chat created event (in addition to the regular chat_created event)
    this.emitChatUpdate(userId, 'delegated_chat_created', {
      delegatedChat: updatedChat,
      parentChatId,
      delegationLevel: currentLevel + 1
    });

    console.log(`✅ [DELEGATION-SUCCESS] Delegated chat created successfully:`, {
      delegatedChatId: updatedChat!.id,
      delegationLevel: currentLevel + 1,
      parentChatId,
      isTemporary: true
    });

    return updatedChat!;
  }

  async getDelegatedChats(userId: string, parentChatId: string): Promise<Chat[]> {
    return Array.from(this.chats.values())
      .filter(chat =>
        chat.userId === userId &&
        chat.parentChatId === parentChatId &&
        (chat.delegationLevel || 0) > 0
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async mergeDelegatedResult(
    userId: string,
    parentChatId: string,
    delegatedChatId: string,
    result: string
  ): Promise<void> {
    console.log(`🔄 [DELEGATION-MERGE] Starting merge process:`, {
      userId,
      parentChatId,
      delegatedChatId,
      resultLength: result.length,
      resultPreview: result.substring(0, 200) + '...'
    });

    const parentChat = await this.getChat(userId, parentChatId);
    const delegatedChat = await this.getChat(userId, delegatedChatId);

    if (!parentChat || !delegatedChat) {
      console.error(`❌ [DELEGATION-MERGE] Missing chats - parent: ${!!parentChat}, delegated: ${!!delegatedChat}`);
      throw new Error('Parent or delegated chat not found');
    }

    console.log(`📊 [DELEGATION-STATS] Delegation stats:`, {
      parentChatId,
      parentTitle: parentChat.title,
      delegatedChatId,
      delegatedTitle: delegatedChat.title,
      delegationLevel: delegatedChat.delegationLevel,
      parentMessageCount: parentChat.messages.length,
      delegatedMessageCount: delegatedChat.messages.length
    });

    // Create a variable name for the delegation result
    const varName = `DELEGATION_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    console.log(`📝 [DELEGATION-VAR] Creating context variable: ${varName}`);

    // Add result to parent's context variables
    const updatedContextVariables = {
      ...parentChat.contextVariables,
      [varName]: result
    };

    // Add a message to parent chat indicating delegation completion
    const completionMessage: Message = {
      chatId: parentChatId,
      from: { id: 'assistant', name: 'Assistant' },
      to: { id: 'user', name: 'User' },
      type: 'system',
      content: `Delegated task completed successfully. Result stored in ${varName}. The delegated agent "${delegatedChat.title}" has finished processing the request.`,
      isHiddenFromUser: false,
    };

    console.log(`💬 [DELEGATION-MESSAGE] Adding completion message to parent chat`);
    await this.addMessage(userId, parentChatId, completionMessage);

    // Also add the actual result content as a visible assistant message
    const resultMessage: Message = {
      chatId: parentChatId,
      from: { id: 'assistant', name: 'Assistant' },
      to: { id: 'user', name: 'User' },
      type: 'response',
      content: result,
      isHiddenFromUser: false,
    };
    console.log(`💬 [DELEGATION-RESULT] Adding result message to parent chat`);
    await this.addMessage(userId, parentChatId, resultMessage);

    console.log(`📂 [DELEGATION-CONTEXT] Updating parent context with ${Object.keys(updatedContextVariables).length} variables`);
    await this.updateChat(userId, parentChatId, {
      contextVariables: updatedContextVariables
    });

    // Keep delegated chat for debugging and record-keeping
    console.log(`🗃️ [DELEGATION-KEEP] Keeping delegated chat: ${delegatedChatId}`);

    console.log(`✅ [DELEGATION-COMPLETE] Merge completed successfully (delegated chat retained):`, {
      parentChatId,
      variableCreated: varName,
      delegatedChatRetained: delegatedChatId
    });
  }

}
