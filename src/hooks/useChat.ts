import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useToolExecution, useTools as useToolsHook } from './useTools';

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
        const response = await fetch(`http://localhost:8080/agents/${request.agentId || 'default'}/send`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messages: request.messages,
            userId: 'default-user', // TODO: Get from auth context
            chatId: undefined, // TODO: Pass chatId if needed
          }),
        });

        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }

        const result = await response.json();
        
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
          'default-user',
          request.agentId,
          undefined, // provider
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
        console.log('🔧 Fetching tools from /users/tools...');
        const response = await fetch('http://localhost:8080/users/tools');
        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }
        const data = await response.json();
        console.log('🔧 Tools fetched successfully:', data.tools?.length || 0, 'tools');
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

// Hook for getting raw model request
export function useRawModelRequest() {
  return useMutation({
    mutationFn: async (chatId: string) => {
      const response = await fetch(`http://localhost:8080/chats/default-user/${chatId}/raw-model-request`);
      if (!response.ok) {
        throw new Error(`Failed to fetch raw model request: ${response.statusText}`);
      }
      const data = await response.json();
      return data.rawModelRequest;
    },
  });
}

