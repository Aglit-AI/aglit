import * as fs from 'fs';
import * as path from 'path';

import { Message, Chat } from '../../shared/types/message-types';

export class ChatService {
  private dataDir: string;
  private chats: Map<string, Chat> = new Map();
  private chatUpdateListeners: ((eventData: any) => void)[] = [];

  constructor() {
    // Create data directory in user's home directory
    const userHome = process.env.HOME || process.env.USERPROFILE || '.';
    this.dataDir = path.join(userHome, '.enterprise-desktop', 'chats');

    // Ensure data directory exists
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }

    // Load existing chats
    this.loadChats();
  }

  private getChatFilePath(userId: string): string {
    return path.join(this.dataDir, `${userId}.json`);
  }

  private loadChats(): void {
    try {
      // Load all chat files
      const files = fs.readdirSync(this.dataDir);

      for (const file of files) {
        if (file.endsWith('.json')) {
          const userId = file.replace('.json', '');
          const filePath = path.join(this.dataDir, file);
          const data = fs.readFileSync(filePath, 'utf8');
          const chats: Chat[] = JSON.parse(data);

          // Convert date strings back to Date objects
          for (const chat of chats) {
            chat.createdAt = new Date(chat.createdAt);
            chat.updatedAt = new Date(chat.updatedAt);
            this.chats.set(`${userId}:${chat.id}`, chat);
          }
        }
      }
    } catch (error) {
      console.error('Failed to load chats:', error);
    }
  }

  private saveChats(userId: string): void {
    try {
      const userChats = Array.from(this.chats.values())
        .filter(chat => chat.userId === userId)
        .map(chat => ({
          ...chat,
          createdAt: this.ensureDate(chat.createdAt).toISOString(),
          updatedAt: this.ensureDate(chat.updatedAt).toISOString(),
          // Ensure context optimization fields are preserved
          contextVariables: chat.contextVariables || {},
          contextVectorSets: chat.contextVectorSets || {},
        }));

      const filePath = this.getChatFilePath(userId);
      fs.writeFileSync(filePath, JSON.stringify(userChats, null, 2));
    } catch (error) {
      console.error('Failed to save chats:', error);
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
    this.saveChats(userId);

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
    this.saveChats(userId);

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
    this.saveChats(userId);

    // Emit chat updated event (message added)
    this.emitChatUpdate(userId, 'message_added', { chatId, message: messageWithTimestamp });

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
    this.saveChats(userId);

    return chat.messages[messageIndex];
  }

  async deleteChat(userId: string, chatId: string): Promise<boolean> {
    const key = `${userId}:${chatId}`;
    const exists = this.chats.has(key);

    if (exists) {
      this.chats.delete(key);
      this.saveChats(userId);
      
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
      this.chats.delete(key);
    }

    this.saveChats(userId);
    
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
    // Get parent chat to inherit context
    const parentChat = await this.getChat(userId, parentChatId);
    if (!parentChat) {
      throw new Error(`Parent chat ${parentChatId} not found`);
    }

    const currentLevel = parentChat.delegationLevel || 0;
    if (currentLevel >= 3) {
      throw new Error('Maximum delegation level (3) reached');
    }

    // Create delegated chat
    const delegatedChat = await this.createChat(
      userId,
      `[DELEGATED] ${agentName}`,
      request,
      agentId
    );

    // Update with delegation properties and inherited context
    const updatedChat = await this.updateChat(userId, delegatedChat.id, {
      delegationLevel: currentLevel + 1,
      parentChatId: parentChatId,
      contextVariables: { ...parentChat.contextVariables },
      contextVectorSets: { ...parentChat.contextVectorSets }
    });

    // Emit delegated chat created event (in addition to the regular chat_created event)
    this.emitChatUpdate(userId, 'delegated_chat_created', {
      delegatedChat: updatedChat,
      parentChatId,
      delegationLevel: currentLevel + 1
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
    const parentChat = await this.getChat(userId, parentChatId);
    const delegatedChat = await this.getChat(userId, delegatedChatId);

    if (!parentChat || !delegatedChat) {
      throw new Error('Parent or delegated chat not found');
    }

    // Create a variable name for the delegation result
    const varName = `DELEGATION_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    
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

    await this.addMessage(userId, parentChatId, completionMessage);
    await this.updateChat(userId, parentChatId, {
      contextVariables: updatedContextVariables
    });

    // Clean up delegated chat after successful completion
    await this.deleteChat(userId, delegatedChatId);
  }

}
