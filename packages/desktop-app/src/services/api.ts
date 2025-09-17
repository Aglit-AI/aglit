import { Chat, Message } from '../components/types';
import { getApiUrl } from '../config/api';

// Extend Window interface for stream handling
declare global {
  interface Window {
    handleStreamData?: (data: any) => void;
  }
}

/**
 * Unified API service that automatically chooses between IPC (Electron) and REST (web)
 * based on the environment, without the calling code needing to know.
 */
class UnifiedAPIService {
  private isElectron(): boolean {
    return !!(window.electronAPI && typeof window.electronAPI === 'object');
  }

  /**
   * Generic method to call either IPC or REST endpoint
   */
  private async callAPI<T>(
    ipcMethod: string,
    restConfig: {
      method: string;
      path: string;
      body?: any;
    },
    ipcArgs?: any[]
  ): Promise<T> {
    // Try IPC first if available
    if (this.isElectron()) {
      try {
        const electronAPI = window.electronAPI as any;
        if (electronAPI[ipcMethod]) {
          const result = await electronAPI[ipcMethod](...(ipcArgs || []));
          console.log(`✅ [API] ${ipcMethod} via IPC:`, result);
          return result;
        }
      } catch (ipcError) {
        console.warn(`⚠️ [API] ${ipcMethod} IPC failed, falling back to REST:`, ipcError);
      }
    }

    // Fallback to REST
    try {
      const response = await fetch(getApiUrl(restConfig.path), {
        method: restConfig.method,
        headers: {
          'Content-Type': 'application/json',
        },
        body: restConfig.body ? JSON.stringify(restConfig.body) : undefined,
      });

      if (!response.ok) {
        throw new Error(`REST API error: ${response.status} ${response.statusText}`);
      }

      const result = await response.json();
      console.log(`✅ [API] ${ipcMethod} via REST:`, result);
      return result;
    } catch (restError) {
      // Suppress console errors for known optional features with 404 errors
      const isOptionalFeature = this.isOptionalFeature(restConfig.path);
      const is404Error =
        restError instanceof Error &&
        (restError.message.includes('404') || restError.message.includes('Not Found'));

      if (isOptionalFeature && is404Error) {
        console.warn(`⚠️ [API] Optional feature not available: ${restConfig.path}`);
      } else {
        console.error(`❌ [API] ${ipcMethod} failed via both IPC and REST:`, restError);
      }

      throw restError;
    }
  }

  private isOptionalFeature(path: string): boolean {
    const optionalFeaturePaths = ['/terminals/profiles', '/terminals', '/mcp/experimental'];
    return optionalFeaturePaths.some(optionalPath => path.includes(optionalPath));
  }

  /**
   * Get environment information (isElectron, hasIPC, etc.)
   */
  getEnvironmentInfo(): { isElectron: boolean; hasIPC: boolean } {
    const isElectron = this.isElectron();
    return {
      isElectron,
      hasIPC: isElectron && !!(window.electronAPI && typeof window.electronAPI === 'object'),
    };
  }

  // Chat API methods
  async listChats(): Promise<{ chats: Chat[] }> {
    return this.callAPI<{ chats: Chat[] }>('listChats', {
      method: 'GET',
      path: `/chats`,
    });
  }

  async getChat(chatId: string): Promise<{ chat: Chat }> {
    return this.callAPI<{ chat: Chat }>(
      'getChat',
      {
        method: 'GET',
        path: `/chats/${chatId}`,
      },
      [chatId]
    );
  }

  async createChat(
    userId: string = 'default-user',
    title?: string,
    initialMessage?: string,
    agentId?: string
  ): Promise<{ chat: Chat }> {
    return this.callAPI<{ chat: Chat }>(
      'createChat',
      {
        method: 'POST',
        path: `/chats`,
        body: { userId, title, initialMessage, agentId },
      },
      [userId, title, initialMessage]
    );
  }

  async updateChat(chatId: string, updates: Partial<Chat>): Promise<{ chat: Chat }> {
    return this.callAPI<{ chat: Chat }>(
      'updateChat',
      {
        method: 'PUT',
        path: `/chats/${chatId}`,
        body: updates,
      },
      [chatId, updates]
    );
  }

  async deleteChat(chatId: string): Promise<void> {
    return this.callAPI<void>(
      'deleteChat',
      {
        method: 'DELETE',
        path: `/chats/${chatId}`,
      },
      [chatId]
    );
  }

  async addMessage(chatId: string, message: Message): Promise<void> {
    return this.callAPI<void>(
      'addMessage',
      {
        method: 'POST',
        path: `/chats/${chatId}/messages`,
        body: message,
      },
      [chatId, message]
    );
  }

  async importChat(importData: {
    chatHistory: Array<{ role: 'user' | 'assistant'; content: string; timestamp?: string }>;
    title?: string;
    summary?: string;
    reason?: string;
    metadata?: Record<string, any>;
  }): Promise<{
    success: boolean;
    importedChatId?: string;
    importedChatTitle?: string;
    importedMessageCount?: number;
    message?: string;
    error?: string;
  }> {
    return this.callAPI<{
      success: boolean;
      importedChatId?: string;
      importedChatTitle?: string;
      importedMessageCount?: number;
      message?: string;
      error?: string;
    }>(
      'importChat',
      {
        method: 'POST',
        path: '/chats/import',
        body: importData,
      },
      [importData]
    );
  }

  async updateMessage(
    chatId: string,
    messageIndex: number,
    updates: Partial<Message>
  ): Promise<void> {
    return this.callAPI<void>(
      'updateMessage',
      {
        method: 'PUT',
        path: `/chats/${chatId}/messages/${messageIndex}`,
        body: updates,
      },
      [chatId, messageIndex, updates]
    );
  }

  // Agent API methods
  async getAllAgents(): Promise<{ agents: any[] }> {
    return this.callAPI<{ agents: any[] }>('getAllAgents', {
      method: 'GET',
      path: '/agents',
    });
  }

  async getAgent(agentId: string): Promise<any> {
    return this.callAPI<any>(
      'getAgent',
      {
        method: 'GET',
        path: `/agents/${agentId}`,
      },
      [agentId]
    );
  }

  async createAgent(agentData: any): Promise<any> {
    return this.callAPI<any>(
      'createAgent',
      {
        method: 'POST',
        path: '/agents',
        body: agentData,
      },
      [agentData]
    );
  }

  async updateAgent(agentId: string, updates: any): Promise<any> {
    return this.callAPI<any>(
      'updateAgent',
      {
        method: 'PUT',
        path: `/agents/${agentId}`,
        body: updates,
      },
      [agentId, updates]
    );
  }

  async deleteAgent(agentId: string): Promise<void> {
    return this.callAPI<void>(
      'deleteAgent',
      {
        method: 'DELETE',
        path: `/agents/${agentId}`,
      },
      [agentId]
    );
  }

  // Tool execution methods
  async executeTool(
    toolName: string,
    args: any,
    userId: string,
    agentId: string,
    providerId: string
  ): Promise<any> {
    return this.callAPI<any>(
      'executeTool',
      {
        method: 'POST',
        path: '/tools/execute',
        body: { toolName, args, userId, agentId, providerId },
      },
      [toolName, args, userId, agentId, providerId]
    );
  }

  async executeAgentTool(agentId: string, toolName: string, args: any = {}): Promise<any> {
    return this.callAPI<any>(
      'executeAgentTool',
      {
        method: 'POST',
        path: `/agents/${agentId}/tools/execute`,
        body: {
          params: {
            name: toolName,
            arguments: args,
          },
        },
      },
      [agentId, toolName, args]
    );
  }

  async closeAllBrowserSessions(): Promise<any> {
    return this.executeAgentTool('browser-explorer', 'close_all_browser_sessions', {});
  }

  async executeToolStreaming(
    toolName: string,
    args: any,
    userId: string,
    agentId: string,
    providerId: string,
    chatId: string,
    onUpdate: (type: string, data: any) => void
  ): Promise<any> {
    return this.callAPI<any>(
      'executeToolStreaming',
      {
        method: 'POST',
        path: '/tools/execute-streaming',
        body: { toolName, args, userId, agentId, providerId, chatId },
      },
      [toolName, args, userId, agentId, providerId, chatId, onUpdate]
    );
  }

  // Model execution methods - Special handling for streaming
  async streamChat(chatId: string, requestBody: any, agentId: string): Promise<any> {
    // Try IPC first if available
    if (this.isElectron()) {
      try {
        const electronAPI = window.electronAPI as any;
        if (electronAPI.streamChat) {
          const result = await electronAPI.streamChat(chatId, requestBody, agentId);
          console.log(`✅ [API] streamChat via IPC:`, result);
          return result;
        }
      } catch (ipcError) {
        console.warn(`⚠️ [API] streamChat IPC failed, falling back to REST:`, ipcError);
      }
    }

    // Fallback to REST with proper SSE handling
    try {
      const response = await fetch(getApiUrl(`/agents/${agentId}/send`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
      });

      if (!response.ok) {
        throw new Error(`REST API error: ${response.status} ${response.statusText}`);
      }

      // Handle SSE stream
      if (!response.body) {
        throw new Error('No response body for streaming');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let sawAnyEvent = false;
      let sawDone = false;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          const chunk = decoder.decode(value);
          const lines = chunk.split('\n').filter(line => line.trim());

          for (const line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const data = JSON.parse(line.slice(6)); // Remove 'data: ' prefix
                sawAnyEvent = true;
                if (data && data.done) sawDone = true;
                if (window.handleStreamData) {
                  window.handleStreamData(data);
                }
              } catch (parseError) {
                console.warn('Failed to parse SSE data:', line);
              }
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      // If the server ended the stream without an explicit done event, emit one so UI can finalize
      if (!sawDone) {
        try {
          if (window.handleStreamData) {
            console.log('⚠️ [API] No explicit done event; emitting synthetic completion');
            window.handleStreamData({ chatId, done: true });
          }
        } catch {}
      }

      console.log(`✅ [API] streamChat via REST completed`);
      return { success: true };
    } catch (restError) {
      console.error(`❌ [API] streamChat failed via both IPC and REST:`, restError);
      throw restError;
    }
  }

  async stopStream(chatId: string): Promise<{ success: boolean }> {
    return this.callAPI<{ success: boolean }>(
      'stopStream',
      {
        method: 'POST',
        path: `/chats/${chatId}/stop`,
      },
      [chatId]
    );
  }

  // System methods
  async showNotification(
    title: string,
    body: string,
    silent: boolean = false
  ): Promise<{ success: boolean; message?: string; error?: string }> {
    return this.callAPI<{ success: boolean; message?: string; error?: string }>(
      'showNotification',
      {
        method: 'POST',
        path: '/system/notification',
        body: { title, body, silent },
      },
      [{ title, body, silent }]
    );
  }

  async openExternal(url: string): Promise<{ success: boolean; error?: string }> {
    return this.callAPI<{ success: boolean; error?: string }>(
      'openExternal',
      {
        method: 'POST',
        path: '/system/open-external',
        body: { url },
      },
      [url]
    );
  }

  async sendTrafficLightHover(isHovered: boolean): Promise<void> {
    return this.callAPI<void>(
      'sendTrafficLightHover',
      {
        method: 'POST',
        path: '/system/traffic-light-hover',
        body: { isHovered },
      },
      [isHovered]
    );
  }

  // Tool and user management methods
  async getUserTools(): Promise<{ tools: any[] }> {
    return this.callAPI<{ tools: any[] }>('getUserTools', {
      method: 'GET',
      path: '/user/tools',
    });
  }

  // Claude Desktop configuration method
  async configureClaudeDesktop(
    agentId: string,
    options: { autoRestart?: boolean } = {}
  ): Promise<{
    success: boolean;
    message?: string;
    error?: string;
    serverName?: string;
    cleanedUpServers?: string[];
    restartAttempted?: boolean;
    restartSucceeded?: boolean;
    restartMethod?: 'applescript' | 'process' | 'shell';
    restartError?: string;
  }> {
    return this.callAPI<{
      success: boolean;
      message?: string;
      error?: string;
      serverName?: string;
      cleanedUpServers?: string[];
      restartAttempted?: boolean;
      restartSucceeded?: boolean;
      restartMethod?: 'applescript' | 'process' | 'shell';
      restartError?: string;
    }>(
      'configureClaudeDesktop',
      {
        method: 'POST',
        path: `/agents/${agentId}/configure-claude`,
        body: { autoRestart: options.autoRestart || false },
      },
      [agentId, options]
    );
  }

  // Disable Claude Desktop agent configuration
  async disableClaudeDesktop(
    agentId: string,
    options: { autoRestart?: boolean } = {}
  ): Promise<{
    success: boolean;
    message?: string;
    error?: string;
    serverName?: string;
    restartAttempted?: boolean;
    restartSucceeded?: boolean;
    restartMethod?: string;
    restartError?: string;
  }> {
    return this.callAPI<{
      success: boolean;
      message?: string;
      error?: string;
      serverName?: string;
      restartAttempted?: boolean;
      restartSucceeded?: boolean;
      restartMethod?: 'applescript' | 'process' | 'shell';
      restartError?: string;
    }>(
      'disableClaudeDesktop',
      {
        method: 'DELETE',
        path: `/agents/${agentId}/configure-claude`,
        body: { autoRestart: options.autoRestart || false },
      },
      [agentId, options]
    );
  }

  // Check Claude Desktop configuration status
  async checkClaudeDesktopStatus(agentId: string): Promise<{
    success: boolean;
    configured: boolean;
    available: boolean;
    reason?: string;
    serverName?: string;
    totalServers?: number;
    otherServers?: string[];
    error?: string;
  }> {
    return this.callAPI<{
      success: boolean;
      configured: boolean;
      available: boolean;
      reason?: string;
      serverName?: string;
      totalServers?: number;
      otherServers?: string[];
      error?: string;
    }>(
      'checkClaudeDesktopStatus',
      {
        method: 'GET',
        path: `/agents/${agentId}/claude-status`,
      },
      [agentId]
    );
  }

  // ChatGPT/OpenAI configuration method
  async configureChatGPT(
    agentId: string,
    options: { type?: 'instruction' | 'action' } = {}
  ): Promise<{
    success: boolean;
    message?: string;
    error?: string;
    configuration?: any;
    type?: string;
    instructions?: string;
  }> {
    return this.callAPI<{
      success: boolean;
      message?: string;
      error?: string;
      configuration?: any;
      type?: string;
      instructions?: string;
    }>(
      'configureChatGPT',
      {
        method: 'POST',
        path: `/agents/${agentId}/configure-chatgpt`,
        body: { type: options.type || 'instruction' },
      },
      [agentId, options]
    );
  }

  // ChatGPT Desktop configuration method (MCP Server)
  async configureChatGPTDesktop(): Promise<{
    success: boolean;
    message?: string;
    error?: string;
    configPath?: string;
    mcpServers?: Array<{ agentId: string; name: string; port: number; running: boolean }>;
  }> {
    return this.callAPI<{
      success: boolean;
      message?: string;
      error?: string;
      configPath?: string;
      mcpServers?: Array<{ agentId: string; name: string; port: number; running: boolean }>;
    }>('configureChatGPTDesktop', {
      method: 'POST',
      path: '/configure-chatgpt-desktop',
    });
  }

  // Browser Profile API methods
  async listBrowserProfiles(): Promise<any> {
    return this.callAPI<any>('listBrowserProfiles', {
      method: 'GET',
      path: '/browser-profiles',
    });
  }

  async createBrowserProfile(profileData: {
    name: string;
    description?: string;
    settings?: any;
  }): Promise<any> {
    return this.callAPI<any>(
      'createBrowserProfile',
      {
        method: 'POST',
        path: '/browser-profiles',
        body: profileData,
      },
      [profileData]
    );
  }

  async getBrowserProfile(profileId: string): Promise<any> {
    return this.callAPI<any>(
      'getBrowserProfile',
      {
        method: 'GET',
        path: `/browser-profiles/${profileId}`,
      },
      [profileId]
    );
  }

  async updateBrowserProfile(profileId: string, updateData: any): Promise<any> {
    return this.callAPI<any>(
      'updateBrowserProfile',
      {
        method: 'PUT',
        path: `/browser-profiles/${profileId}`,
        body: updateData,
      },
      [profileId, updateData]
    );
  }

  async deleteBrowserProfile(profileId: string): Promise<any> {
    return this.callAPI<any>(
      'deleteBrowserProfile',
      {
        method: 'DELETE',
        path: `/browser-profiles/${profileId}`,
      },
      [profileId]
    );
  }

  // Terminal Profile API methods (using /terminals/profiles/<id> pattern)
  async listTerminalProfiles(): Promise<any> {
    return this.callAPI<any>('listTerminalProfiles', {
      method: 'GET',
      path: '/terminals/profiles',
    });
  }

  async createTerminalProfile(profileData: {
    name: string;
    description?: string;
    defaultWorkingDirectory?: string;
    settings?: any;
  }): Promise<any> {
    return this.callAPI<any>(
      'createTerminalProfile',
      {
        method: 'POST',
        path: '/terminals/profiles',
        body: profileData,
      },
      [profileData]
    );
  }

  async getTerminalProfile(profileId: string): Promise<any> {
    return this.callAPI<any>(
      'getTerminalProfile',
      {
        method: 'GET',
        path: `/terminals/profiles/${profileId}`,
      },
      [profileId]
    );
  }

  async updateTerminalProfile(profileId: string, updateData: any): Promise<any> {
    return this.callAPI<any>(
      'updateTerminalProfile',
      {
        method: 'PUT',
        path: `/terminals/profiles/${profileId}`,
        body: updateData,
      },
      [profileId, updateData]
    );
  }

  async deleteTerminalProfile(profileId: string): Promise<any> {
    return this.callAPI<any>(
      'deleteTerminalProfile',
      {
        method: 'DELETE',
        path: `/terminals/profiles/${profileId}`,
      },
      [profileId]
    );
  }

  async launchTerminalSession(profileId: string, options?: any): Promise<any> {
    return this.callAPI<any>(
      'launchTerminalSession',
      {
        method: 'POST',
        path: `/terminals/profiles/${profileId}/launch`,
        body: options,
      },
      [profileId, options]
    );
  }

  async closeAllTerminalSessions(): Promise<any> {
    return this.callAPI<any>('closeAllTerminalSessions', {
      method: 'POST',
      path: '/terminals/sessions/close-all',
    });
  }

  // Generic HTTP methods for direct API calls
  async get<T = any>(path: string): Promise<T> {
    return this.callAPI<T>(`get_${path.replace(/[^a-zA-Z0-9]/g, '_')}`, {
      method: 'GET',
      path: path,
    });
  }

  async post<T = any>(path: string, body?: any): Promise<T> {
    return this.callAPI<T>(`post_${path.replace(/[^a-zA-Z0-9]/g, '_')}`, {
      method: 'POST',
      path: path,
      body: body,
    });
  }

  async put<T = any>(path: string, body?: any): Promise<T> {
    return this.callAPI<T>(`put_${path.replace(/[^a-zA-Z0-9]/g, '_')}`, {
      method: 'PUT',
      path: path,
      body: body,
    });
  }

  async delete<T = any>(path: string): Promise<T> {
    return this.callAPI<T>(`delete_${path.replace(/[^a-zA-Z0-9]/g, '_')}`, {
      method: 'DELETE',
      path: path,
    });
  }
}

// Export singleton instance
const api = new UnifiedAPIService();
export default api;
