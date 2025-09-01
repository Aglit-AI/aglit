import { useChatStateStore } from '../stores/chatStateStore';
import { Message, Chat, Provider } from '../components/types';
import { AVAILABLE_MODELS, getModelById, Model } from '../config/models';

export interface ChatRouterDependencies {
  // Add any dependencies needed for chat functionality
}

export interface ChatRequest {
  messages: Message[];
  agentId?: string;
  provider?: Provider;
  model?: string;
}

export interface ChatResponse {
  success: boolean;
  content?: string;
  toolCalls?: Array<{
    name: string;
    arguments: Record<string, any>;
  }>;
  error?: string;
  chatId?: string;
}

export interface ModelStatus {
  id: string;
  name: string;
  provider: string;
  isInstalled: boolean;
  isDownloading: boolean;
  downloadProgress?: number;
  error?: string;
}

export interface DownloadProgress {
  modelName: string;
  progress: number;
  status: 'downloading' | 'completed' | 'error';
  message: string;
}

export class ChatRouter {
  private store = useChatStateStore.getState();
  private downloadProgress: Map<string, DownloadProgress> = new Map();
  private eventListeners: Map<string, Set<(progress: DownloadProgress) => void>> = new Map();

  // Create a new chat
  createChat(initialMessage?: string): Promise<string> {
    return this.store.createChat(initialMessage);
  }

  // Get current chat
  getCurrentChat(): Chat | null {
    const chat = this.store.getCurrentChat();
    return chat || null;
  }

  // Get all chats
  getAllChats(): Chat[] {
    return this.store.chats;
  }

  // Select a chat
  selectChat(chatId: string): void {
    this.store.selectChat(chatId);
  }

  // Update chat
  updateChat(chatId: string, updates: Partial<Chat>): void {
    this.store.updateChat(chatId, updates);
  }

  // Delete chat
  deleteChat(chatId: string): void {
    this.store.deleteChat(chatId);
  }

  // Clear all chats
  clearChats(): void {
    this.store.clearChats();
  }

  // Set current view
  setCurrentView(view: 'home' | 'agents' | 'chat'): void {
    this.store.setCurrentView(view);
  }

  // Get current view
  getCurrentView(): 'home' | 'agents' | 'chat' {
    return this.store.currentView;
  }

  // Set provider
  setProvider(provider: Provider): void {
    this.store.setProvider(provider);
  }

  // Get current provider
  getCurrentProvider(): Provider {
    return this.store.provider;
  }

  // Set selected model
  setSelectedModel(model: string): void {
    this.store.setSelectedModel(model);
  }

  // Get selected model
  getSelectedModel(): string {
    return this.store.selectedModel;
  }

  // Initialize example chats
  initializeExampleChats(): void {
    this.store.initializeExampleChats();
  }

  // Add message to current chat
  addMessageToCurrentChat(message: Message): boolean {
    const currentChat = this.getCurrentChat();
    if (!currentChat) return false;

    this.store.addMessageToChat(currentChat.id, message);
    return true;
  }

  // Add message to specific chat
  addMessageToChat(chatId: string, message: Message): boolean {
    this.store.addMessageToChat(chatId, message);
    return true;
  }

  // Get chat by ID
  getChatById(chatId: string): Chat | null {
    const chat = this.store.getChatById(chatId);
    return chat || null;
  }

  // Check if chat exists
  chatExists(chatId: string): boolean {
    return this.store.chats.some(chat => chat.id === chatId);
  }

  // Get chat count
  getChatCount(): number {
    return this.store.chats.length;
  }

  // Get recent chats (last N chats)
  getRecentChats(count: number = 5): Chat[] {
    return this.store.chats.slice(0, count);
  }

  // Search chats by title or content
  searchChats(query: string): Chat[] {
    return this.store.searchChats(query);
  }

  // Get chat statistics
  getChatStats() {
    return this.store.getChatStats();
  }

  // Get chats by date range
  getChatsByDateRange(startDate: Date, endDate: Date): Chat[] {
    return this.store.chats.filter(chat => 
      chat.createdAt >= startDate && chat.createdAt <= endDate
    );
  }

  // Get chats by provider
  getChatsByProvider(provider: Provider): Chat[] {
    // Note: This would require adding provider to Chat interface
    // For now, return all chats
    return this.store.chats;
  }

  // Export chat data
  exportChat(chatId: string): Chat | null {
    const chat = this.getChatById(chatId);
    if (!chat) return null;
    
    // Return a clean copy without internal state
    return {
      ...chat,
      messages: chat.messages.map(msg => ({
        role: msg.role,
        content: msg.content
      }))
    };
  }

  // Import chat data
  importChat(chatData: Omit<Chat, 'id' | 'createdAt' | 'updatedAt'>): string {
    const chatId = `imported_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    const newChat: Chat = {
      ...chatData,
      id: chatId,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    
    // Add to store
    this.store.updateChat(chatId, newChat);
    
    return chatId;
  }

  // Duplicate chat
  duplicateChat(chatId: string): string | null {
    const originalChat = this.getChatById(chatId);
    if (!originalChat) return null;
    
    const newChatId = `duplicate_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const duplicatedChat: Chat = {
      ...originalChat,
      id: newChatId,
      title: `${originalChat.title} (Copy)`,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    
    // Add to store
    this.store.updateChat(newChatId, duplicatedChat);
    
    return newChatId;
  }

  // MODEL VALIDATION AND DOWNLOAD METHODS

  // Check if a model is installed
  async checkModelStatus(modelId: string): Promise<ModelStatus> {
    try {
      const model = getModelById(modelId);
      if (!model) {
        throw new Error(`Model ${modelId} not found in configuration`);
      }

      // For Ollama models, check if they're installed
      if (model.provider === 'ollama') {
        const response = await fetch('/api/models/ollama/status', {
          method: 'GET',
          headers: { 'Content-Type': 'application/json' }
        });

        if (response.ok) {
          const data = await response.json();
          const isInstalled = data.models?.some((m: any) => m.name === modelId);
          
          return {
            id: modelId,
            name: model.name,
            provider: model.provider,
            isInstalled,
            isDownloading: false
          };
        }
      }

      // For API-based models (Qwen, OpenAI, etc.), assume they're available
      return {
        id: modelId,
        name: model.name,
        provider: model.provider,
        isInstalled: true,
        isDownloading: false
      };
    } catch (error) {
      return {
        id: modelId,
        name: modelId,
        provider: 'unknown',
        isInstalled: false,
        isDownloading: false,
        error: error instanceof Error ? error.message : 'Unknown error'
      };
    }
  }

  // Check multiple models at once
  async checkMultipleModels(modelIds: string[]): Promise<ModelStatus[]> {
    const promises = modelIds.map(id => this.checkModelStatus(id));
    return Promise.all(promises);
  }

  // Download a model with progress tracking
  async downloadModel(modelId: string): Promise<void> {
    const model = getModelById(modelId);
    if (!model) {
      throw new Error(`Model ${modelId} not found`);
    }

    if (model.provider !== 'ollama') {
      throw new Error(`Download not supported for provider: ${model.provider}`);
    }

    // Initialize download progress
    const downloadId = `download_${modelId}_${Date.now()}`;
    this.downloadProgress.set(downloadId, {
      modelName: modelId,
      progress: 0,
      status: 'downloading',
      message: 'Starting download...'
    });

    try {
      // Start the download
      const response = await fetch('/api/models/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelName: modelId })
      });

      if (!response.ok) {
        throw new Error(`Download failed: ${response.statusText}`);
      }

      // Set up SSE for progress tracking
      const eventSource = new EventSource(`/api/models/ollama/progress/${modelId}`);
      
      eventSource.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          this.updateDownloadProgress(downloadId, {
            modelName: modelId,
            progress: data.progress || 0,
            status: data.status || 'downloading',
            message: data.message || 'Downloading...'
          });
        } catch (error) {
          console.error('Error parsing progress event:', error);
        }
      };

      eventSource.onerror = () => {
        this.updateDownloadProgress(downloadId, {
          modelName: modelId,
          progress: 100,
          status: 'completed',
          message: 'Download completed'
        });
        eventSource.close();
      };

      // Wait for completion
      await this.waitForDownloadCompletion(downloadId);
      
    } catch (error) {
      this.updateDownloadProgress(downloadId, {
        modelName: modelId,
        progress: 0,
        status: 'error',
        message: error instanceof Error ? error.message : 'Download failed'
      });
      throw error;
    }
  }

  // Get current download progress
  getDownloadProgress(modelId: string): DownloadProgress | undefined {
    for (const [downloadId, progress] of this.downloadProgress) {
      if (progress.modelName === modelId) {
        return progress;
      }
    }
    return undefined;
  }

  // Subscribe to download progress updates
  subscribeToProgress(modelId: string, callback: (progress: DownloadProgress) => void): () => void {
    if (!this.eventListeners.has(modelId)) {
      this.eventListeners.set(modelId, new Set());
    }
    
    const listeners = this.eventListeners.get(modelId)!;
    listeners.add(callback);

    // Return unsubscribe function
    return () => {
      listeners.delete(callback);
      if (listeners.size === 0) {
        this.eventListeners.delete(modelId);
      }
    };
  }

  // Update download progress and notify listeners
  private updateDownloadProgress(downloadId: string, progress: DownloadProgress): void {
    this.downloadProgress.set(downloadId, progress);
    
    // Notify listeners
    const listeners = this.eventListeners.get(progress.modelName);
    if (listeners) {
      listeners.forEach(callback => callback(progress));
    }
  }

  // Wait for download completion
  private async waitForDownloadCompletion(downloadId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const checkProgress = () => {
        const progress = this.downloadProgress.get(downloadId);
        if (!progress) {
          reject(new Error('Download progress not found'));
          return;
        }

        if (progress.status === 'completed') {
          resolve();
        } else if (progress.status === 'error') {
          reject(new Error(progress.message));
        } else {
          // Check again in 100ms
          setTimeout(checkProgress, 100);
        }
      };

      checkProgress();
    });
  }

  // Get all available models with their status
  async getAllModelsWithStatus(): Promise<ModelStatus[]> {
    const modelIds = AVAILABLE_MODELS.map(model => model.id);
    return this.checkMultipleModels(modelIds);
  }

  // Validate that a model is ready for use
  async validateModelForUse(modelId: string): Promise<{ isValid: boolean; status: ModelStatus; needsDownload: boolean }> {
    const status = await this.checkModelStatus(modelId);
    const needsDownload = !status.isInstalled && status.provider === 'ollama';
    
    return {
      isValid: status.isInstalled || status.provider !== 'ollama',
      status,
      needsDownload
    };
  }

  // Clean up completed downloads
  cleanupCompletedDownloads(): void {
    for (const [downloadId, progress] of this.downloadProgress) {
      if (progress.status === 'completed' || progress.status === 'error') {
        this.downloadProgress.delete(downloadId);
      }
    }
  }

  // Get all available models from config
  getAllAvailableModels(): Model[] {
    return AVAILABLE_MODELS;
  }

  // Get models for a specific provider
  getModelsForProvider(provider: string): Model[] {
    return AVAILABLE_MODELS.filter(model => model.provider === provider);
  }
}

// Export singleton instance
export const chatRouter = new ChatRouter();

// Export hook for React components
export const useChatRouter = () => {
  return chatRouter;
};
