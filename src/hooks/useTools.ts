import { useCallback, useEffect, useState } from 'react';

import {
  AgentContextsResponse,
  AgentToolsListResponse,
  AgentToolsResponse,
  AllToolsResponse,
  AvailableToolsResponse,
  ConnectionsResponse,
  ProvidersResponse,
  RevokeConnectionResponse,
  ToolCategoriesResponse,
  UserToolsResponse,
} from '../../shared/types/agent-types';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';
import {
  RequestOptions,
  ToolExecutionErrorResponse,
  ToolExecutionResponse,
  ToolExecutionSuccessResponse,
} from '../../shared/types/api';

// Types moved from the tools service
export interface MCPConnection {
  id: string;
  providerId: string;
  providerName: string;
  createdAt: string;
  updatedAt: string;
}

export interface MCPTool {
  id: string;
  name: string;
  description: string;
  providerId?: string;
  category?: string;
  requiredScopes?: string[];
  inputSchema?: any;
}

export interface MCPProvider {
  id: string;
  name: string;
  scopes: string[];
}

// Base configuration
const BASE_URL = 'http://localhost:8080';

// Utility function for making requests
async function makeRequest(endpoint: string, options: RequestOptions = {}): Promise<unknown> {
  const url = `${BASE_URL}${endpoint}`;

  try {
    const response = await window.fetch(url, {
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
      ...options,
    });

    const tryParse = async () => {
      try {
        return await response.json();
      } catch {
        return null;
      }
    };

    if (!response.ok) {
      const body = await tryParse();
      const serverMsg = body && (body.error || body.message || body.technical_details);
      const err = new Error(serverMsg || `HTTP ${response.status}: ${response.statusText}`);
      (err as any).details = body || null;
      throw err;
    }

    const data = await tryParse();
    return data;
  } catch (error) {
    console.error(`MCP API request failed: ${endpoint}`, error);
    throw error;
  }
}

// Hook for OAuth management
export function useOAuth() {
  const [connections, setConnections] = useState<MCPConnection[]>([]);
  const [providers, setProviders] = useState<MCPProvider[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadConnections = useCallback(async (userId: string) => {
    try {
      setLoading(true);
      setError(null);
      const response = (await makeRequest(
        `/mcp/auth/connections/${userId}`
      )) as ConnectionsResponse;
      setConnections(response.connections);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadProviders = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = (await makeRequest('/providers')) as ProvidersResponse;
      setProviders(response.providers);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }, []);

  const startAuth = useCallback(async (providerId: string, userId: string): Promise<string> => {
    try {
      setError(null);
      // The MCP auth route redirects directly, so we construct the URL and open it
      const authUrl = `http://localhost:8080/mcp/auth/${providerId}?userId=${userId}`;

      // Open in user's default browser (works in both Electron and web)
      if (typeof window !== 'undefined') {
        // Check if we're in Electron
        if ((window as any).electronAPI?.openExternal) {
          (window as any).electronAPI.openExternal(authUrl);
        } else {
          // Fallback for web or if electronAPI is not available
          window.open(authUrl, '_blank');
        }
      }

      return authUrl;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    }
  }, []);

  const waitForAuth = useCallback(
    async (providerId: string, userId: string, maxWaitTime: number = 120000): Promise<boolean> => {
      const startTime = Date.now();
      const pollInterval = 2000; // Check every 2 seconds

      return new Promise((resolve, reject) => {
        const checkAuth = async () => {
          try {
            const response = (await makeRequest(
              `/mcp/auth/connections/${userId}`
            )) as ConnectionsResponse;
            const hasConnection = response.connections?.some(
              (conn: MCPConnection) => conn.providerId === providerId
            );

            if (hasConnection) {
              resolve(true);
              return;
            }

            // Check if we've exceeded max wait time
            if (Date.now() - startTime > maxWaitTime) {
              reject(
                new Error(
                  'Authentication timeout - please complete authentication in the browser and try again'
                )
              );
              return;
            }

            // Continue polling
            setTimeout(checkAuth, pollInterval);
          } catch (error) {
            reject(error);
          }
        };

        // Start checking immediately
        checkAuth();
      });
    },
    []
  );

  const revokeConnection = useCallback(
    async (userId: string, providerId: string): Promise<boolean> => {
      try {
        setError(null);
        const response = (await makeRequest(`/mcp/auth/connections/${userId}/${providerId}`, {
          method: 'DELETE',
        })) as RevokeConnectionResponse;
        return response.success;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      }
    },
    []
  );

  return {
    connections,
    providers,
    loading,
    error,
    loadConnections,
    loadProviders,
    startAuth,
    waitForAuth,
    revokeConnection,
  };
}

// Hook for tool discovery and management
export function useTools() {
  const [tools, setTools] = useState<MCPTool[]>([]);
  const [categories, setCategories] = useState<Array<{ category: string; count: number }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getAllTools = useCallback(async (agentId?: string): Promise<MCPTool[]> => {
    try {
      setLoading(true);
      setError(null);
      // Always fetch all available tools for the AgentsPage
      // The agentId parameter is used to show which tools are currently selected for that agent
      const path = '/agents/tools';
      const response = (await makeRequest(path)) as AllToolsResponse;
      // Handle both old and new response formats
      const rawTools = response.tools || response.availableTools || [];
      // API should provide id already, but fallback to name if needed for backwards compatibility
      const tools = rawTools.map(tool => ({
        ...tool,
        id: tool.id || tool.name,
        name: tool.name || tool.id,
      }));
      setTools(tools);
      return tools;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const getToolCategories = useCallback(async (): Promise<
    Array<{ category: string; count: number }>
  > => {
    try {
      setError(null);
      const response = (await makeRequest('/tools/categories')) as ToolCategoriesResponse;
      setCategories(response.categories);
      return response.categories;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    }
  }, []);

  const getAvailableTools = useCallback(
    async (userId: string): Promise<{ available: MCPTool[]; unavailable: MCPTool[] }> => {
      try {
        setError(null);
        const response = (await makeRequest(`/tools/available`)) as AvailableToolsResponse;
        const available = (response.tools || response.availableTools || []).map(tool => ({
          ...tool,
          id: tool.id || tool.name,
          name: tool.name || tool.id,
        }));
        const unavailable = (response.unavailableTools || []).map(tool => ({
          ...tool,
          id: tool.id || tool.name,
          name: tool.name || tool.id,
        }));
        return {
          available,
          unavailable,
        };
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      }
    },
    []
  );

  return {
    tools,
    categories,
    loading,
    error,
    getAllTools,
    getToolCategories,
    getAvailableTools,
  };
}

// Hook for agent tool management
export function useAgentTools() {
  const [agentTools, setAgentTools] = useState<string[]>([]);
  const [agentContexts, setAgentContexts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 1. Get all possible tools for a user
  const getUserTools = useCallback(async (userId: string): Promise<UserToolsResponse> => {
    try {
      setLoading(true);
      setError(null);
      const response = (await makeRequest(
        `/agents/users/tools?userId=${userId}`
      )) as UserToolsResponse;
      return response;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  // 2. Get tools registered on a specific agent
  const getAgentToolsById = useCallback(async (agentId: string): Promise<AgentToolsResponse> => {
    try {
      setLoading(true);
      setError(null);
      const response = (await makeRequest(`/agents/agents/${agentId}/tools`)) as AgentToolsResponse;
      const tools = response.tools || [];
      setAgentTools(tools.map(t => t.name));
      return response;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  // 3. Execute a tool based on agent configuration
  const executeAgentTool = useCallback(
    async (agentId: string, toolName: string, args: Record<string, any>, userId: string) => {
      try {
        setLoading(true);
        setError(null);

        const requestBody = {
          toolName,
          arguments: args,
          userId,
        };

        const response = await makeRequest(`/agents/agents/${agentId}/execute`, {
          method: 'POST',
          body: JSON.stringify(requestBody),
        });

        return response;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const getAgentTools = useCallback(
    async (agentId: string): Promise<AgentToolsListResponse['tools']> => {
      try {
        setLoading(true);
        setError(null);
        const response = (await makeRequest(
          `/agents/tools/agent/${agentId}`
        )) as AgentToolsListResponse;
        const tools = response.tools || [];
        setAgentTools(tools.map(t => t.name));
        return tools;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      } finally {
        setLoading(false);
      }
    },
    []
  );

  const getAgentContexts = useCallback(async (agentId: string): Promise<Record<string, string>> => {
    try {
      setLoading(true);
      setError(null);
      const response = (await makeRequest(`/agents/${agentId}/contexts`)) as AgentContextsResponse;
      const contexts = response.contexts || {};
      setAgentContexts(contexts);
      return contexts;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  const updateAgentTools = useCallback(
    async (
      agentId: string,
      toolIds: string[],
      contextsByTool?: Record<string, string>,
      autoExecuteTools?: Record<string, boolean>
    ): Promise<boolean> => {
      try {
        setError(null);
        const response = (await makeRequest(`/agents/${agentId}/tools`, {
          method: 'PUT',
          body: JSON.stringify({
            toolIds,
            contexts: contextsByTool || {},
            autoExecuteTools: autoExecuteTools || {},
          }),
        })) as { success?: boolean };
        return !!response?.success;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      }
    },
    []
  );

  return {
    agentTools,
    agentContexts,
    loading,
    error,
    getUserTools,
    getAgentToolsById,
    executeAgentTool,
    getAgentTools,
    getAgentContexts,
    updateAgentTools,
  };
}

// Re-export for backward compatibility
export type ToolExecutionResult = ToolExecutionResponse;
export type ToolExecutionSuccess<T = unknown> = ToolExecutionSuccessResponse<T>;
export type ToolExecutionError = ToolExecutionErrorResponse;

// Helper function to check if a tool with the same name and arguments has been executed in the chat
function findCachedToolResult(
  chatId: string,
  toolName: string,
  args: Record<string, unknown>,
  chatStateStore?: any
): ToolExecutionResult | null {
  if (!chatStateStore) {
    return null;
  }

  try {
    const chatState = chatStateStore.getState();
    const chat = chatState.chats.find((c: any) => c.id === chatId);

    if (!chat) return null;

    // Look for tool messages that contain raw tool result JSON
    for (const message of chat.messages) {
      if (message.type === 'tool') {
        try {
          // Try to parse the message content as JSON
          const toolResult = JSON.parse(message.content);
          
          // Check if this is a tool result with matching name and arguments
          if (toolResult.toolName === toolName && toolResult.arguments) {
            // Compare arguments using JSON string comparison
            if (JSON.stringify(toolResult.arguments) === JSON.stringify(args)) {
              console.log(`🔄 [CACHE] Found cached result for ${toolName}:`, toolResult.result);
              return toolResult.result as ToolExecutionResult;
            }
          }
        } catch {
          // Not a JSON message, continue
        }
      }
    }

    return null;
  } catch (error) {
    console.warn('Error checking cached tool results:', error);
    return null;
  }
}

// Hook for tool execution
export function useToolExecution() {
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chatStateStore = useChatStateStore;

  const executeTool = useCallback(
    async (
      toolName: string,
      args: Record<string, unknown>,
      userId: string,
      agentId?: string,
      provider?: string,
      chatId?: string
    ): Promise<ToolExecutionResult> => {
      try {
        setExecuting(true);
        setError(null);

        // Check for cached results if chatId is provided
        if (chatId) {
          const cachedResult = findCachedToolResult(chatId, toolName, args, chatStateStore);
          if (cachedResult) {
            console.log(`🔄 [CACHE] Using cached result for ${toolName}, skipping execution`);
            setExecuting(false);
            return cachedResult;
          }
        }

        const requestBody = {
          toolName,
          arguments: args,
          userId,
          agentId,
          provider,
          chatId,
        };


        const response = (await makeRequest(
          `/agents/${agentId || 'executive-assistant-default'}/execute`,
          {
            method: 'POST',
            body: JSON.stringify(requestBody),
          }
        )) as ToolExecutionResponse;


        if (response.success) {
          return response as ToolExecutionSuccess;
        } else {
          const errorResponse = response as ToolExecutionErrorResponse;
          console.error(`❌ Tool execution failed for ${toolName}:`, errorResponse.error);

          // Check if this is a "File not found" error for Google Drive tools
          if (errorResponse.error && errorResponse.error.includes('File not found') && 
              (toolName === 'google_drive_read_file' || toolName === 'google_drive_write_file') && chatId) {
            
            // Extract file ID from error message or args
            const fileId = args.fileId || 'unknown';
            
            // Send a hidden message to inform about the invalid file ID
            const { sendMessage } = useMessageStore.getState();
            sendMessage({
              chatId: chatId,
              from: { name: 'System', id: 'system' },
              to: { name: 'Assistant', id: 'assistant' },
              content: `The file ID "${fileId}" is invalid or the file cannot be found. Please check the file ID and try again with the correct ID from a google_drive_list search.`,
              type: 'system',
              isHiddenFromUser: true
            }).catch((err) => {
              console.warn('Failed to send hidden file not found message:', err);
            });
          }

          // Check if this is a SCOPE_REQUIRED error from the response
          if (errorResponse.error === 'SCOPE_REQUIRED' && errorResponse.requiredScope) {
            return {
              success: false,
              error: 'SCOPE_REQUIRED',
              requiredScope: errorResponse.requiredScope,
              providerId: errorResponse.providerId,
              authUrl: errorResponse.authUrl,
              message: errorResponse.message,
            } as ToolExecutionError;
          }

          return {
            success: false,
            error: errorResponse.error || 'Tool execution failed',
            message: errorResponse.message,
          } as ToolExecutionError;
        }
      } catch (error: unknown) {
        // Check if this is a scope-related error from the server
        if (
          error &&
          typeof error === 'object' &&
          'details' in error &&
          error.details &&
          typeof error.details === 'object' &&
          'error' in error.details &&
          error.details.error === 'SCOPE_REQUIRED'
        ) {
          return {
            success: false,
            error: 'SCOPE_REQUIRED',
            requiredScope: (error.details as any).requiredScope,
            providerId: (error.details as any).providerId,
            authUrl: (error.details as any).authUrl,
            message: (error.details as any).message,
          } as ToolExecutionError;
        }

        // Also check if the error message itself contains SCOPE_REQUIRED
        if (
          error instanceof Error &&
          error.message &&
          error.message.startsWith('SCOPE_REQUIRED:')
        ) {
          const requiredScope = error.message.split(':')[1];
          return {
            success: false,
            error: 'SCOPE_REQUIRED',
            requiredScope,
            providerId: 'google', // Default to google for now
            authUrl: '', // Will be generated by the frontend
            message: `This tool requires the '${requiredScope}' scope. Please re-authenticate to grant access.`,
          } as ToolExecutionError;
        }

        // Check if this is a "File not found" error from the catch block
        if (error instanceof Error && error.message.includes('File not found') && 
            (toolName === 'google_drive_read_file' || toolName === 'google_drive_write_file') && chatId) {
          
          // Extract file ID from error message or args
          const fileId = args.fileId || 'unknown';
          
          // Send a hidden message to inform about the invalid file ID
          const { sendMessage } = useMessageStore.getState();
          sendMessage({
            chatId: chatId,
            from: { name: 'System', id: 'system' },
            to: { name: 'Assistant', id: 'assistant' },
            content: `The file ID "${fileId}" is invalid or the file cannot be found. Please check the file ID and try again with the correct ID from a google_drive_list search.`,
            type: 'system',
            isHiddenFromUser: true
          }).catch((err) => {
            console.warn('Failed to send hidden file not found message:', err);
          });
        }

        setError(error instanceof Error ? error.message : 'Unknown error');
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error occurred',
          message: 'An unexpected error occurred during tool execution',
        } as ToolExecutionError;
      } finally {
        setExecuting(false);
      }
    },
    [chatStateStore]
  );

  return {
    executing,
    error,
    executeTool,
  };
}

// Hook for health checking
export function useHealthCheck() {
  const [health, setHealth] = useState<{
    status: string;
    totalProviders: number;
    totalTools: number;
    activeConnections: number;
    recentExecutions: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkHealth = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = (await makeRequest('/health')) as {
        status: string;
        totalProviders: number;
        totalTools: number;
        activeConnections: number;
        recentExecutions: number;
      };
      setHealth(response);
      return response;
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      throw err;
    } finally {
      setLoading(false);
    }
  }, []);

  return {
    health,
    loading,
    error,
    checkHealth,
  };
}
