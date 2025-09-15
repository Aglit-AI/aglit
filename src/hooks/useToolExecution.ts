import { useCallback, useState } from 'react';

import { JSONRPCResponse } from '../../shared/types/api';
import { getApiUrl } from '../config/api';
import { useChatStateStore } from '../stores/chatStateStore';
import { ToolExecutionResult } from '../types/toolTypes';
import {
  findCachedToolResult,
  handleChatContextUpdate,
  handleFileNotFoundError,
  handleScopeError,
  makeRequest,
} from '../utils/toolUtils';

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

        const response = (await makeRequest(
          `/agents/${agentId || 'executive-assistant-default'}/tools/execute`,
          {
            method: 'POST',
            body: JSON.stringify(requestBody),
          }
        )) as JSONRPCResponse;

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

        const executeUrl = getApiUrl(
          `/agents/${agentId || 'executive-assistant-default'}/tools/execute`
        );

        console.log(`🔧 [TOOL-EXECUTION] Calling tool: ${toolName}`, {
          url: executeUrl,
          body: mcpRequestBody,
        });

        const response = await fetch(executeUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(mcpRequestBody),
        });

        console.log(`🔧 [TOOL-EXECUTION] Response status: ${response.status}`, {
          ok: response.ok,
          statusText: response.statusText,
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`🔧 [TOOL-EXECUTION] Error response:`, errorText);
          throw new Error(`HTTP ${response.status}: ${response.statusText} - ${errorText}`);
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
