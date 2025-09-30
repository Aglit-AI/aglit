import { useCallback, useState } from 'react';

import jsonic from 'jsonic';

import { JSONRPCResponse } from '../../shared/types/api';
import { useChatStateStore } from '../stores/chatStateStore';
import { useMessageStore } from '../stores/messageStore';
import { ToolExecutionResult } from '../types/toolTypes';
import api from './api';

// Helper function to handle scope-related errors
function handleScopeError(error: any): JSONRPCResponse | null {
  if (
    error &&
    typeof error === 'object' &&
    'details' in error &&
    error.details &&
    typeof error.details === 'object' &&
    'error' in error.details &&
    (error.details as any).error === 'SCOPE_REQUIRED'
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
        },
      },
    };
  }

  if (error instanceof Error && error.message && error.message.startsWith('SCOPE_REQUIRED:')) {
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
          authUrl: '',
        },
      },
    };
  }

  return null;
}

// Utility function to handle file not found errors for Google Drive tools
function handleFileNotFoundError(
  error: any,
  toolName: string,
  args: Record<string, unknown>,
  chatId?: string
): void {
  if (!chatId) return;

  const isGoogleDriveTool =
    toolName === 'google_drive_read_file' || toolName === 'google_drive_write_file';
  const message = (error instanceof Error ? error.message : error?.message) || '';
  const hasFileNotFoundError = message.includes('File not found');

  if (isGoogleDriveTool && hasFileNotFoundError) {
    const fileId = args.fileIds
      ? Array.isArray(args.fileIds)
        ? args.fileIds.join(', ')
        : args.fileIds
      : args.fileId || 'unknown';

    const { sendMessage } = useMessageStore.getState();
    sendMessage({
      chatId,
      from: { name: 'System', id: 'system' },
      to: { name: 'Assistant', id: 'assistant' },
      content: `The file ID "${fileId}" is invalid or the file cannot be found. Please check the file ID and try again with the correct ID from a google_drive_list search.`,
      type: 'system',
      isHiddenFromUser: true,
    }).catch(err => {
      console.warn('Failed to send hidden file not found message:', err);
    });
  }
}

// Handle chat context updates when backend notifies about changes
async function handleChatContextUpdate(updatedContext: any, chatStateStore: any): Promise<void> {
  if (!updatedContext.chatId || !updatedContext.hasContextVariables) return;

  console.log(
    `🔄 [CHAT UPDATE] Received updated context notification for chat ${updatedContext.chatId}:`,
    {
      hasContextVariables: updatedContext.hasContextVariables,
      variableCount: updatedContext.variableNames?.length || 0,
      vectorSetCount: updatedContext.vectorSetIds?.length || 0,
    }
  );

  console.log(
    `🔄 [CHAT RELOAD] Triggering chat reload for ${updatedContext.chatId} to get updated variables`
  );

  try {
    const result = await api.call<any>({ method: 'GET', path: `/chats/${updatedContext.chatId}` });
    if (result?.chat && result.chat.contextVariables) {
      console.log(
        `✅ [CHAT RELOAD] Loaded updated chat with ${Object.keys(result.chat.contextVariables).length} variables`
      );
      chatStateStore.getState().updateChat(updatedContext.chatId, result.chat);
      return;
    }
  } catch (err) {
    console.warn('Failed to reload specific chat:', err);
  }

  chatStateStore.getState().listChats();
}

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

    for (const message of chat.messages) {
      if (message.type === 'tool') {
        try {
          const toolResult = jsonic(message.content);

          if (toolResult.toolName === toolName && toolResult.arguments) {
            if (JSON.stringify(toolResult.arguments) === JSON.stringify(args)) {
              console.log(`🔄 [CACHE] Found cached result for ${toolName}:`, toolResult.result);
              return toolResult.result as ToolExecutionResult;
            }
          }
        } catch {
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
      agentId?: string,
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
            arguments: args,
          },
          _meta: {
            chatId,
            agentId,
          },
        };

        console.log('🔍 [USETOOLS-DEBUG] Making request:', {
          url: `/agents/${agentId || 'executive-assistant-default'}/tools/execute`,
          body: requestBody,
        });

        const response = await api.call<JSONRPCResponse>({
          method: 'POST',
          path: `/agents/${agentId || 'executive-assistant-default'}/tools/execute`,
          body: requestBody,
        });

        console.log('🔍 [USETOOLS-DEBUG] Raw response:', response);

        console.log(`📨 [TOOL RESPONSE] Received response for ${toolName}:`, {
          hasResult: 'result' in response,
          hasError: 'error' in response,
          hasUpdatedContext:
            'result' in response ? !!(response.result as any)._meta?.updatedChatContext : false,
          responseKeys: Object.keys(response),
        });

        if ('result' in response && response.result) {
          // Handle updated chat context if present
          if ((response.result as any)._meta?.updatedChatContext) {
            const updatedContext = (response.result as any)._meta.updatedChatContext;
            if (chatStateStore) {
              await handleChatContextUpdate(updatedContext, chatStateStore);
            }
          }

          return response;
        } else if ('error' in response && response.error) {
          const errorResponse = response.error;
          console.error(`❌ Tool execution failed for ${toolName}:`, errorResponse.message);

          // Handle file not found errors for Google Drive tools
          handleFileNotFoundError(errorResponse, toolName, args, chatId);

          // Check if this is a SCOPE_REQUIRED error from the response
          if (errorResponse.code === -32004 && errorResponse.data) {
            const authData = errorResponse.data;
            return {
              jsonrpc: '2.0',
              id: response.id,
              error: {
                code: -32004,
                message: 'Authentication required',
                data: authData,
              },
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
              message: 'Unexpected response format',
            },
          };
        }
      } catch (error: unknown) {
        // Check for scope-related errors
        const scopeError = handleScopeError(error);
        if (scopeError) {
          return scopeError;
        }

        // Handle file not found errors for Google Drive tools
        handleFileNotFoundError(error, toolName, args, chatId);

        setError(error instanceof Error ? error.message : 'Unknown error');
        return {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32000,
            message: error instanceof Error ? error.message : 'Unknown error occurred',
          },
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
      agentId?: string,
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
            arguments: args,
          },
          _meta: {
            stream: true,
            progressToken,
            chatId,
            agentId,
          },
        };

        console.log(`🔧 [TOOL-EXECUTION] Calling tool: ${toolName}`, {
          url: `/agents/${agentId || 'executive-assistant-default'}/tools/execute`,
          body: mcpRequestBody,
        });

        const response = await api.call<Response>({
          method: 'POST',
          path: `/agents/${agentId || 'executive-assistant-default'}/tools/execute`,
          body: mcpRequestBody,
          headers: {
            'Content-Type': 'application/json',
          },
          rawResponse: true,
        });

        console.log(`🔧 [TOOL-EXECUTION] Response status: ${response.status}`, {
          ok: response.ok,
          statusText: response.statusText,
        });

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
                const message = JSON.parse(line.slice(6)); // Remove 'data: ' prefix

                // Handle our custom streaming events (from agent service)
                if (message.type && message.data !== undefined) {
                  if (onStreamUpdate) {
                    onStreamUpdate(message.type, message.data);
                  }

                  // Store result when we get the 'result' event
                  if (message.type === 'result') {
                    result = message.data;
                  }
                  // Handle background execution started
                  else if (message.type === 'background_started') {
                    result = {
                      jsonrpc: '2.0' as const,
                      id: Date.now(),
                      result: {
                        content: [
                          {
                            type: 'text',
                            text: message.data.message,
                          },
                        ],
                        isBackgroundExecution: true,
                        backgroundExecutionId: message.data.executionId,
                        _meta: {
                          backgroundExecution: message.data.backgroundExecution,
                        },
                      },
                    };
                  }
                  // Handle timeout that switched to background
                  else if (message.type === 'timeout_background_switch') {
                    result = {
                      jsonrpc: '2.0' as const,
                      id: Date.now(),
                      result: {
                        content: [
                          {
                            type: 'text',
                            text: message.data.message,
                          },
                        ],
                        isBackgroundExecution: true,
                        backgroundExecutionId: message.data.executionId,
                        wasTimeoutSwitch: true,
                        originalTimeout: message.data.originalTimeout,
                        _meta: {
                          backgroundExecution: message.data.backgroundExecution,
                        },
                      },
                    };
                  }
                }
                // Handle MCP JSON-RPC notifications and responses
                else if (
                  message.method === 'notifications/progress' &&
                  message.params?.progressToken === progressToken
                ) {
                  // Progress notification
                  if (onStreamUpdate) {
                    onStreamUpdate('progress', {
                      progress: message.params.progress,
                      total: message.params.total,
                      message: message.params.message,
                    });
                  }
                } else if (message.jsonrpc === '2.0' && message.id !== undefined) {
                  // Final JSON-RPC response (success or error)
                  result = message;

                  if (onStreamUpdate) {
                    if (message.error) {
                      onStreamUpdate('error', message.error);
                    } else {
                      onStreamUpdate('result', message.result);
                    }
                  }
                }
              } catch (parseError) {
                console.warn('Failed to parse streaming message:', line, parseError);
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
          responseKeys: Object.keys(result),
        });

        // Handle the result the same way as the regular executeTool
        if ('result' in result && result.result) {
          // Handle updated chat context if present
          if ((result.result as any)._meta?.updatedChatContext) {
            const updatedContext = (result.result as any)._meta.updatedChatContext;
            if (chatStateStore) {
              await handleChatContextUpdate(updatedContext, chatStateStore);
            }
          }

          return result;
        } else if ('error' in result && result.error) {
          const errorResponse = result.error;
          console.error(
            `❌ Streaming tool execution failed for ${toolName}:`,
            errorResponse.message
          );
          return result;
        } else {
          // Unexpected response format
          return {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32000,
              message: 'Unexpected streaming response format',
            },
          };
        }
      } catch (error: unknown) {
        setError(error instanceof Error ? error.message : 'Unknown error');
        return {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32000,
            message: error instanceof Error ? error.message : 'Unknown error occurred',
          },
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

/**
 * Hook for monitoring background tool executions
 */
export function useBackgroundToolMonitoring() {
  const [backgroundExecutions, setBackgroundExecutions] = useState<Record<string, any>>({});
  const [monitoringExecutions, setMonitoringExecutions] = useState<Set<string>>(new Set());

  const monitorBackgroundExecution = useCallback(
    async (executionId: string, agentId: string, onUpdate?: (output: any) => void) => {
      if (monitoringExecutions.has(executionId)) {
        return; // Already monitoring
      }

      setMonitoringExecutions(prev => new Set(prev).add(executionId));

      try {
        // Start monitoring loop
        const pollInterval = setInterval(async () => {
          try {
            // Background monitoring tools have been removed - skip monitoring
            return;
            const result = await api.executeAgentTool(agentId, {
              toolName: 'tool_output', // DISABLED - tool no longer exists
              arguments: { tool_execution_id: executionId },
              userId: 'default-user',
            });

            if (result && !result.isError) {
              const executionData = result._meta?.execution;
              if (executionData) {
                setBackgroundExecutions(prev => ({
                  ...prev,
                  [executionId]: executionData,
                }));

                if (onUpdate) {
                  onUpdate(executionData);
                }

                // Stop monitoring if execution is complete
                if (
                  ['completed', 'failed', 'cancelled', 'timeout'].includes(executionData.status)
                ) {
                  clearInterval(pollInterval);
                  setMonitoringExecutions(prev => {
                    const newSet = new Set(prev);
                    newSet.delete(executionId);
                    return newSet;
                  });
                }
              }
            }
          } catch (error) {
            console.error('Background monitoring error:', error);
            // Continue monitoring despite errors
          }
        }, 2000); // Poll every 2 seconds

        // Cleanup after 10 minutes to prevent infinite polling
        setTimeout(() => {
          clearInterval(pollInterval);
          setMonitoringExecutions(prev => {
            const newSet = new Set(prev);
            newSet.delete(executionId);
            return newSet;
          });
        }, 600000);
      } catch (error) {
        console.error('Failed to start background monitoring:', error);
        setMonitoringExecutions(prev => {
          const newSet = new Set(prev);
          newSet.delete(executionId);
          return newSet;
        });
      }
    },
    [monitoringExecutions]
  );

  const cancelBackgroundExecution = useCallback(async (executionId: string, agentId: string) => {
    try {
      // Background monitoring tools have been removed - skip cancellation
      console.warn('Background execution cancellation disabled - monitoring tools removed');
      return;
      await api.executeAgentTool(agentId, {
        toolName: 'kill_tool_execution', // DISABLED - tool no longer exists
        arguments: { tool_execution_id: executionId },
        userId: 'default-user',
      });

      // Remove from monitoring
      setMonitoringExecutions(prev => {
        const newSet = new Set(prev);
        newSet.delete(executionId);
        return newSet;
      });

      // Update status
      setBackgroundExecutions(prev => ({
        ...prev,
        [executionId]: {
          ...prev[executionId],
          status: 'cancelled',
        },
      }));
    } catch (error) {
      console.error('Failed to cancel background execution:', error);
    }
  }, []);

  const getBackgroundExecution = useCallback(
    (executionId: string) => {
      return backgroundExecutions[executionId];
    },
    [backgroundExecutions]
  );

  const getActiveBackgroundExecutions = useCallback(() => {
    return Object.values(backgroundExecutions).filter(
      (execution: any) => execution?.status === 'running'
    );
  }, [backgroundExecutions]);

  return {
    backgroundExecutions,
    monitoringExecutions,
    monitorBackgroundExecution,
    cancelBackgroundExecution,
    getBackgroundExecution,
    getActiveBackgroundExecutions,
  };
}
