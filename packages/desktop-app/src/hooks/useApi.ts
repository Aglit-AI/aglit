import { useCallback } from 'react';

import { Chat, Message } from '@aglit-ai/types';

import api from './api';

/**
 * Hook that provides convenient wrappers around the generic API call method.
 * This maintains the benefits of type safety while using the new unified API system.
 */
export const useApi = () => {
  // Chat API methods
  const listChats = useCallback(async () => {
    return api.call<{ chats: Chat[] }>({
      method: 'GET',
      path: '/chats/',
    });
  }, []);

  const getChat = useCallback(async (chatId: string) => {
    return api.call<{ chat: Chat }>({
      method: 'GET',
      path: '/chats/:chatId',
      params: { chatId },
    });
  }, []);

  const createChat = useCallback(
    async (
      userId: string = 'default-user',
      title?: string,
      initialMessage?: string,
      agentId?: string
    ) => {
      return api.call<{ chat: Chat }>({
        method: 'POST',
        path: '/chats/',
        body: { userId, title, initialMessage, agentId },
      });
    },
    []
  );

  const updateChat = useCallback(async (chatId: string, updates: Partial<Chat>) => {
    return api.call<{ chat: Chat }>({
      method: 'PUT',
      path: '/chats/:chatId',
      params: { chatId },
      body: updates,
    });
  }, []);

  const deleteChat = useCallback(async (chatId: string) => {
    return api.call<void>({
      method: 'DELETE',
      path: '/chats/:chatId',
      params: { chatId },
    });
  }, []);

  const addMessage = useCallback(async (chatId: string, message: Message) => {
    return api.call<void>({
      method: 'POST',
      path: '/chats/:chatId/messages',
      params: { chatId },
      body: message,
    });
  }, []);

  const updateMessage = useCallback(
    async (chatId: string, messageIndex: number, updates: Partial<Message>) => {
      return api.call<void>({
        method: 'PUT',
        path: '/chats/:chatId/messages/:messageIndex',
        params: { chatId, messageIndex: messageIndex.toString() },
        body: updates,
      });
    },
    []
  );

  const importChat = useCallback(
    async (importData: {
      chatHistory: Array<{ role: 'user' | 'assistant'; content: string; timestamp?: string }>;
      title?: string;
      summary?: string;
      reason?: string;
      metadata?: Record<string, any>;
    }) => {
      return api.call<{
        success: boolean;
        importedChatId?: string;
        importedChatTitle?: string;
        importedMessageCount?: number;
        message?: string;
        error?: string;
      }>({
        method: 'POST',
        path: '/chats/import',
        body: importData,
      });
    },
    []
  );

  const stopStream = useCallback(async (chatId: string) => {
    return api.call<{ success: boolean }>({
      method: 'POST',
      path: '/chats/:chatId/stop',
      params: { chatId },
    });
  }, []);

  // Agent API methods
  const getAllAgents = useCallback(async () => {
    if (typeof window !== 'undefined' && (window as any).__PUBLIC_CHAT_MODE__ === true) {
      return { agents: [] };
    }
    return api.call<{ agents: any[] }>({
      method: 'GET',
      path: '/agents',
    });
  }, []);

  const getAgent = useCallback(async (agentId: string) => {
    return api.call<any>({
      method: 'GET',
      path: '/agents/:agentId',
      params: { agentId },
    });
  }, []);

  const createAgent = useCallback(async (agentData: any) => {
    return api.call<any>({
      method: 'POST',
      path: '/agents',
      body: agentData,
    });
  }, []);

  const updateAgent = useCallback(async (agentId: string, updates: any) => {
    return api.call<any>({
      method: 'PUT',
      path: '/agents/:agentId',
      params: { agentId },
      body: updates,
    });
  }, []);

  const deleteAgent = useCallback(async (agentId: string) => {
    return api.call<void>({
      method: 'DELETE',
      path: '/agents/:agentId',
      params: { agentId },
    });
  }, []);

  // Tool execution methods
  const executeTool = useCallback(
    async (toolName: string, args: any, userId: string, agentId: string, providerId: string) => {
      return api.call<any>({
        method: 'POST',
        path: '/tools/execute',
        body: { toolName, args, userId, agentId, providerId },
      });
    },
    []
  );

  const executeAgentTool = useCallback(
    async (agentId: string, toolName: string, args: any = {}, reason?: string) => {
      return api.call<any>({
        method: 'POST',
        path: '/agents/:agentId/tools/execute',
        params: { agentId },
        body: {
          params: {
            name: toolName,
            arguments: {
              ...args,
              ...(reason ? { x_aglit_ai_tool_reason: reason } : {}),
            },
          },
        },
      });
    },
    []
  );

  const closeAllBrowserSessions = useCallback(async () => {
    return executeAgentTool('source-verifier-agent', 'close_all_browser_sessions', {});
  }, [executeAgentTool]);

  // System methods
  const showNotification = useCallback(
    async (title: string, body: string, silent: boolean = false) => {
      return api.call<{ success: boolean; message?: string; error?: string }>({
        method: 'POST',
        path: '/system/notification',
        body: { title, body, silent },
      });
    },
    []
  );

  const openExternal = useCallback(async (url: string) => {
    return api.call<{ success: boolean; error?: string }>({
      method: 'POST',
      path: '/system/open-external',
      body: { url },
    });
  }, []);

  const sendTrafficLightHover = useCallback(async (isHovered: boolean) => {
    return api.call<void>({
      method: 'POST',
      path: '/system/traffic-light-hover',
      body: { isHovered },
    });
  }, []);

  // Claude Desktop configuration methods
  const configureClaudeDesktop = useCallback(
    async (agentId: string, options: { autoRestart?: boolean } = {}) => {
      return api.call<{
        success: boolean;
        message?: string;
        error?: string;
        serverName?: string;
        cleanedUpServers?: string[];
        restartAttempted?: boolean;
        restartSucceeded?: boolean;
        restartMethod?: 'applescript' | 'process' | 'shell';
        restartError?: string;
      }>({
        method: 'POST',
        path: '/agents/:agentId/configure-claude',
        params: { agentId },
        body: { autoRestart: options.autoRestart || false },
      });
    },
    []
  );

  const disableClaudeDesktop = useCallback(
    async (agentId: string, options: { autoRestart?: boolean } = {}) => {
      return api.call<{
        success: boolean;
        message?: string;
        error?: string;
        serverName?: string;
        restartAttempted?: boolean;
        restartSucceeded?: boolean;
        restartMethod?: string;
        restartError?: string;
      }>({
        method: 'DELETE',
        path: '/agents/:agentId/configure-claude',
        params: { agentId },
        body: { autoRestart: options.autoRestart || false },
      });
    },
    []
  );

  const checkClaudeDesktopStatus = useCallback(async (agentId: string) => {
    return api.call<{
      success: boolean;
      configured: boolean;
      available: boolean;
      reason?: string;
      serverName?: string;
      totalServers?: number;
      otherServers?: string[];
      error?: string;
    }>({
      method: 'GET',
      path: '/agents/:agentId/claude-status',
      params: { agentId },
    });
  }, []);

  // ChatGPT configuration methods
  const configureChatGPT = useCallback(
    async (agentId: string, options: { type?: 'instruction' | 'action' } = {}) => {
      return api.call<{
        success: boolean;
        message?: string;
        error?: string;
        configuration?: any;
        type?: string;
        instructions?: string;
      }>({
        method: 'POST',
        path: '/agents/:agentId/configure-chatgpt',
        params: { agentId },
        body: { type: options.type || 'instruction' },
      });
    },
    []
  );

  const configureChatGPTDesktop = useCallback(async () => {
    return api.call<{
      success: boolean;
      message?: string;
      error?: string;
      configPath?: string;
      mcpServers?: Array<{ agentId: string; name: string; port: number; running: boolean }>;
    }>({
      method: 'POST',
      path: '/configure-chatgpt-desktop',
    });
  }, []);

  // User tools
  const getUserTools = useCallback(async () => {
    return api.call<{ tools: any[] }>({
      method: 'GET',
      path: '/user/tools',
    });
  }, []);

  // Generic HTTP methods for direct API calls
  const get = useCallback(async <T = any>(path: string) => {
    return api.call<T>({
      method: 'GET',
      path: path,
    });
  }, []);

  const post = useCallback(async <T = any>(path: string, body?: any) => {
    return api.call<T>({
      method: 'POST',
      path: path,
      body: body,
    });
  }, []);

  const put = useCallback(async <T = any>(path: string, body?: any) => {
    return api.call<T>({
      method: 'PUT',
      path: path,
      body: body,
    });
  }, []);

  const del = useCallback(async <T = any>(path: string) => {
    return api.call<T>({
      method: 'DELETE',
      path: path,
    });
  }, []);

  return {
    // Chat API
    listChats,
    getChat,
    createChat,
    updateChat,
    deleteChat,
    addMessage,
    updateMessage,
    importChat,
    stopStream,

    // Agent API
    getAllAgents,
    getAgent,
    createAgent,
    updateAgent,
    deleteAgent,

    // Tool execution
    executeTool,
    executeAgentTool,
    closeAllBrowserSessions,

    // System
    showNotification,
    openExternal,
    sendTrafficLightHover,

    // Claude Desktop
    configureClaudeDesktop,
    disableClaudeDesktop,
    checkClaudeDesktopStatus,

    // ChatGPT
    configureChatGPT,
    configureChatGPTDesktop,

    // User tools
    getUserTools,

    // Generic HTTP methods
    get,
    post,
    put,
    delete: del,

    // Direct access to the underlying API call method
    call: api.call.bind(api),

    // Special streaming method
    streamChat: api.streamChat.bind(api),

    // Environment info
    getEnvironmentInfo: api.getEnvironmentInfo.bind(api),
  };
};
