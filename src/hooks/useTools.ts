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
  UpdatedChatContext,
  JSONRPCResponse,
  CallToolResult,
  CallToolResultChunk,
  TextContent,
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

// Re-export for backward compatibility with MCP types
export type ToolExecutionResult = JSONRPCResponse;
export type ToolExecutionSuccess = JSONRPCResponse;
export type ToolExecutionError = JSONRPCResponse;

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
          jsonrpc: '2.0',
          method: 'tools/call',
          id: Date.now(),
          params: {
            name: toolName,
            arguments: args
          },
          _meta: {
            chatId,
            userId,
            agentId,
            provider
          }
        };


        const response = (await makeRequest(
          `/agents/${agentId || 'executive-assistant-default'}/tools/execute`,
          {
            method: 'POST',
            body: JSON.stringify(requestBody),
          }
        )) as JSONRPCResponse;

        console.log(`📨 [TOOL RESPONSE] Received response for ${toolName}:`, {
          hasResult: 'result' in response,
          hasError: 'error' in response,
          hasUpdatedContext: 'result' in response ? !!(response.result as any)._meta?.updatedChatContext : false,
          responseKeys: Object.keys(response)
        });

        if ('result' in response && response.result) {
          // Handle updated chat context if present  
          if ((response.result as any)._meta?.updatedChatContext) {
            const updatedContext = (response.result as any)._meta.updatedChatContext;
            console.log(`🔄 [CHAT UPDATE] Received updated context notification for chat ${updatedContext.chatId}:`, {
              hasContextVariables: updatedContext.hasContextVariables,
              variableCount: updatedContext.variableNames?.length || 0,
              vectorSetCount: updatedContext.vectorSetIds?.length || 0
            });
            
            // Since we only received variable names (not values), we need to reload the chat
            // The chat was already saved on the backend with the actual variable values
            if (chatStateStore && updatedContext.chatId && updatedContext.hasContextVariables) {
              console.log(`🔄 [CHAT RELOAD] Triggering chat reload for ${updatedContext.chatId} to get updated variables`);
              
              // First try to get the specific chat from backend to get updated contextVariables
              try {
                (async () => {
                  if (window.electronAPI && 'getChat' in window.electronAPI) {
                    const updatedChat = await (window.electronAPI as any).getChat('default-user', updatedContext.chatId);
                    if (updatedChat && updatedChat.contextVariables) {
                      console.log(`✅ [CHAT RELOAD] Loaded updated chat with ${Object.keys(updatedChat.contextVariables).length} variables`);
                      chatStateStore.getState().updateChat(updatedContext.chatId, updatedChat);
                    }
                  }
                })().catch(err => {
                  console.warn('Failed to reload specific chat:', err);
                  // Fallback to reloading all chats
                  chatStateStore.getState().listChats();
                });
              } catch (err) {
                console.warn('Failed to reload chat, falling back to full reload:', err);
                chatStateStore.getState().listChats();
              }
            }
          }
          
          return response;
        } else if ('error' in response && response.error) {
          const errorResponse = response.error;
          console.error(`❌ Tool execution failed for ${toolName}:`, errorResponse.message);

          // Check if this is a "File not found" error for Google Drive tools
          if (errorResponse.message && errorResponse.message.includes('File not found') && 
              (toolName === 'google_drive_read_files' || toolName === 'google_drive_write_file') && chatId) {
            
            // Extract file ID from error message or args
            const fileId = args.fileIds ? (Array.isArray(args.fileIds) ? args.fileIds.join(', ') : args.fileIds) : args.fileId || 'unknown';
            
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
          if (errorResponse.code === -32004 && errorResponse.data) {
            const authData = errorResponse.data;
            return {
              jsonrpc: '2.0',
              id: response.id,
              error: {
                code: -32004,
                message: 'Authentication required',
                data: authData
              }
            };
          }

          return response;
        } else {
          // Unexpected response format
          return {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32000,
              message: 'Unexpected response format'
            }
          };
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
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32004,
              message: 'Authentication required',
              data: {
                requiredScope: (error.details as any).requiredScope,
                providerId: (error.details as any).providerId,
                authUrl: (error.details as any).authUrl,
              }
            }
          };
        }

        // Also check if the error message itself contains SCOPE_REQUIRED
        if (
          error instanceof Error &&
          error.message &&
          error.message.startsWith('SCOPE_REQUIRED:')
        ) {
          const requiredScope = error.message.split(':')[1];
          return {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32004,
              message: `This tool requires the '${requiredScope}' scope. Please re-authenticate to grant access.`,
              data: {
                requiredScope,
                providerId: 'google',
                authUrl: ''
              }
            }
          };
        }

        // Check if this is a "File not found" error from the catch block
        if (error instanceof Error && error.message.includes('File not found') && 
            (toolName === 'google_drive_read_files' || toolName === 'google_drive_write_file') && chatId) {
          
          // Extract file ID from error message or args
          const fileId = args.fileIds ? (Array.isArray(args.fileIds) ? args.fileIds.join(', ') : args.fileIds) : args.fileId || 'unknown';
          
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
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32000,
            message: error instanceof Error ? error.message : 'Unknown error occurred'
          }
        } as JSONRPCResponse;
      } finally {
        setExecuting(false);
      }
    },
    [chatStateStore]
  );

  const executeToolStreaming = useCallback(
    async (
      toolName: string,
      args: Record<string, unknown>,
      userId: string,
      agentId?: string,
      provider?: string,
      chatId?: string,
      onStreamUpdate?: (type: string, data: any) => void
    ): Promise<ToolExecutionResult> => {
      try {
        setExecuting(true);
        setError(null);

        // Create MCP-compliant request body with streaming flag and progress token
        const progressToken = `progress_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        const mcpRequestBody = {
          jsonrpc: '2.0',
          method: 'tools/call',
          id: Date.now(),
          params: {
            name: toolName,
            arguments: args
          },
          _meta: {
            stream: true,
            progressToken,
            chatId,
            userId,
            agentId,
            provider
          }
        };

        const response = await fetch(`${BASE_URL}/agents/${agentId || 'executive-assistant-default'}/tools/execute`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(mcpRequestBody),
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        if (!response.body) {
          throw new Error('No response body for streaming request');
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let result: ToolExecutionResult | null = null;

        try {
          while (true) {
            const { done, value } = await reader.read();
            
            if (done) break;

            const chunk = decoder.decode(value, { stream: true });
            const lines = chunk.split('\n');

            for (const line of lines) {
              if (line.trim() === '' || !line.startsWith('data: ')) continue;

              try {
                const jsonRpcMessage = JSON.parse(line.slice(6)); // Remove 'data: ' prefix
                
                // Handle MCP JSON-RPC notifications and responses
                if (jsonRpcMessage.method === 'notifications/progress' && jsonRpcMessage.params?.progressToken === progressToken) {
                  // Progress notification
                  if (onStreamUpdate) {
                    onStreamUpdate('progress', {
                      progress: jsonRpcMessage.params.progress,
                      total: jsonRpcMessage.params.total,
                      message: jsonRpcMessage.params.message
                    });
                  }
                } else if (jsonRpcMessage.jsonrpc === '2.0' && jsonRpcMessage.id !== undefined) {
                  // Final JSON-RPC response (success or error)
                  result = jsonRpcMessage;
                  
                  if (onStreamUpdate) {
                    if (jsonRpcMessage.error) {
                      onStreamUpdate('error', jsonRpcMessage.error);
                    } else {
                      onStreamUpdate('result', jsonRpcMessage.result);
                    }
                  }
                }
              } catch (parseError) {
                console.warn('Failed to parse MCP JSON-RPC message:', line, parseError);
              }
            }
          }
        } finally {
          reader.releaseLock();
        }

        if (!result) {
          throw new Error('No result received from streaming execution');
        }

        console.log(`📨 [STREAMING TOOL RESPONSE] Received response for ${toolName}:`, {
          hasResult: !!(result as any).result,
          hasError: !!(result as any).error,
          hasUpdatedContext: !!(result as any).result?._meta?.updatedChatContext,
          responseKeys: Object.keys(result)
        });

        // Handle the result the same way as the regular executeTool
        if ('result' in result && result.result) {
          // Handle updated chat context if present
          if ((result.result as any)._meta?.updatedChatContext) {
            const updatedContext = (result.result as any)._meta.updatedChatContext;
            console.log(`🔄 [CHAT UPDATE] Received updated context notification for chat ${updatedContext.chatId}:`, {
              hasContextVariables: updatedContext.hasContextVariables,
              variableCount: updatedContext.variableNames?.length || 0,
              vectorSetCount: updatedContext.vectorSetIds?.length || 0
            });
            
            if (chatStateStore && updatedContext.chatId && updatedContext.hasContextVariables) {
              console.log(`🔄 [CHAT RELOAD] Triggering chat reload for ${updatedContext.chatId} to get updated variables`);
              
              try {
                (async () => {
                  if (window.electronAPI && 'getChat' in window.electronAPI) {
                    const updatedChat = await (window.electronAPI as any).getChat('default-user', updatedContext.chatId);
                    if (updatedChat && updatedChat.contextVariables) {
                      console.log(`✅ [CHAT RELOAD] Loaded updated chat with ${Object.keys(updatedChat.contextVariables).length} variables`);
                      chatStateStore.getState().updateChat(updatedContext.chatId, updatedChat);
                    }
                  }
                })().catch(err => {
                  console.warn('Failed to reload specific chat:', err);
                  chatStateStore.getState().listChats();
                });
              } catch (err) {
                console.warn('Failed to reload chat, falling back to full reload:', err);
                chatStateStore.getState().listChats();
              }
            }
          }
          
          return result;
        } else if ('error' in result && result.error) {
          const errorResponse = result.error;
          console.error(`❌ Streaming tool execution failed for ${toolName}:`, errorResponse.message);
          return result;
        } else {
          // Unexpected response format
          return {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32000,
              message: 'Unexpected streaming response format'
            }
          };
        }
      } catch (error: unknown) {
        setError(error instanceof Error ? error.message : 'Unknown error');
        return {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32000,
            message: error instanceof Error ? error.message : 'Unknown error occurred'
          }
        } as JSONRPCResponse;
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
    executeToolStreaming,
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
