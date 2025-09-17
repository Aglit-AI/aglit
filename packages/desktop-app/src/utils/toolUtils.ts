import jsonic from 'jsonic';

import { JSONRPCResponse, RequestOptions } from '../../shared/types/api';
import { getApiUrl } from '../config/api';
import api from '../services/api';
import { useMessageStore } from '../stores/messageStore';
import { ToolExecutionResult } from '../types/toolTypes';

// Utility function for making requests
export async function makeRequest(
  endpoint: string,
  options: RequestOptions = {}
): Promise<unknown> {
  const url = getApiUrl(endpoint);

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

// Utility function to handle scope-related errors
export function handleScopeError(error: any): JSONRPCResponse | null {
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
        },
      },
    };
  }

  // Also check if the error message itself contains SCOPE_REQUIRED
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
export function handleFileNotFoundError(
  error: any,
  toolName: string,
  args: Record<string, unknown>,
  chatId?: string
): void {
  if (!chatId) return;

  const isGoogleDriveTool =
    toolName === 'google_drive_read_file' || toolName === 'google_drive_write_file';
  const hasFileNotFoundError =
    (error instanceof Error && error.message.includes('File not found')) ||
    (error.message && error.message.includes('File not found'));

  if (isGoogleDriveTool && hasFileNotFoundError) {
    // Extract file ID from error message or args
    const fileId = args.fileIds
      ? Array.isArray(args.fileIds)
        ? args.fileIds.join(', ')
        : args.fileIds
      : args.fileId || 'unknown';

    // Send a hidden message to inform about the invalid file ID
    const { sendMessage } = useMessageStore.getState();
    sendMessage({
      chatId: chatId,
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

// Utility function to handle chat context updates
export async function handleChatContextUpdate(
  updatedContext: any,
  chatStateStore: any
): Promise<void> {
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

  // First try to get the specific chat from backend to get updated contextVariables
  try {
    const result = await api.getChat(updatedContext.chatId);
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

  // Fallback to reloading all chats
  chatStateStore.getState().listChats();
}

// Utility function to normalize tool objects (handle both id and name fields)
export function normalizeToolObject(tool: any): any {
  return {
    ...tool,
    id: tool.id || tool.name,
    name: tool.name || tool.id,
  };
}

// Helper function to check if a tool with the same name and arguments has been executed in the chat
export function findCachedToolResult(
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
          const toolResult = jsonic(message.content);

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
