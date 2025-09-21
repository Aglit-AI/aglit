import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useToolExecution, useTools as useToolsHook } from './useTools';
import api from '../services/api';

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp?: Date;
}

export interface ChatRequest {
  messages: ChatMessage[];
  agentId?: string;
}

export interface ChatResponse {
  success: boolean;
  content?: string;
  toolCalls?: Array<{
    name: string;
    arguments: Record<string, any>;
  }>;
  error?: string;
}

export interface Tool {
  id: string;
  name: string;
  description: string;
  inputSchema?: Record<string, any>;
  category?: string;
  providerId?: string;
}

export interface ToolExecutionRequest {
  toolName: string;
  arguments: Record<string, any>;
  agentId?: string;
  chatId?: string;
}

export interface ToolExecutionResponse {
  success: boolean;
  result?: any;
  error?: string;
}

// Query keys for caching
export const chatKeys = {
  all: ['chat'] as const,
  tools: () => [...chatKeys.all, 'tools'] as const,
  messages: (chatId: string) => [...chatKeys.all, 'messages', chatId] as const,
};

// Chat hook for sending messages
export function useSendChatMessage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (request: ChatRequest): Promise<ChatResponse> => {
      try {
        // Send request to backend agent chat service
        const result = await api.call({
          method: 'POST',
          path: `/agents/${request.agentId || 'default'}/send`,
          body: {
            messages: request.messages,
            userId: 'default-user', // TODO: Replace with actual user ID from auth context
            chatId: undefined, // TODO: Pass chatId when available from export context
          }
        });
        
        return {
          success: result.success,
          content: result.content,
          toolCalls: result.toolCalls,
          error: result.error,
        };
      } catch (error) {
        console.error('Chat request failed:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    },
    onSuccess: (data, variables) => {
      // Invalidate related queries if needed
      if (variables.agentId) {
        queryClient.invalidateQueries({ queryKey: chatKeys.tools() });
      }
    },
  });
}

// Hook for executing tools
export function useExecuteTool() {
  const queryClient = useQueryClient();
  const { executeTool } = useToolExecution();

  return useMutation({
    mutationFn: async (request: ToolExecutionRequest): Promise<ToolExecutionResponse> => {
      try {
        const result = await executeTool(
          request.toolName,
          request.arguments,
          request.agentId,
          request.chatId
        );

        return {
          success: true,
          result,
        };
      } catch (error: any) {
        console.error('Tool execution failed:', error);

        // Check if this is an OAuth error that should be re-thrown to trigger OAuth flow
        if (error.message === 'SCOPE_REQUIRED' && error.scopeError) {
          // Re-throw OAuth errors so they can be handled by ActionExecutionContext
          throw error;
        }

        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    },
    onSuccess: () => {
      // Invalidate tools cache after execution
      queryClient.invalidateQueries({ queryKey: chatKeys.tools() });
    },
  });
}

// Hook for getting available tools
export function useAvailableTools(agentId?: string) {
  return useQuery({
    queryKey: chatKeys.tools(),
    queryFn: async (): Promise<Tool[]> => {
      try {
        // Fetch all available tools for the user
        const data = await api.call({ method: 'GET', path: '/user/tools' });
        return data.tools || [];
      } catch (error) {
        console.error('Failed to fetch tools:', error);
        return [];
      }
    },
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
}

// Hook for getting tools (alias for useAvailableTools)
export function useTools(agentId?: string) {
  return useAvailableTools(agentId);
}


