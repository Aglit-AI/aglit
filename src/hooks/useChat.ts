import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { streamText } from 'ai';
import { createOllama } from 'ollama-ai-provider';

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
  const { getAllTools } = useToolsHook();

  return useMutation({
    mutationFn: async (request: ChatRequest): Promise<ChatResponse> => {
      try {
        // Get available tools for this agent
        let availableTools: Tool[] = [];
        try {
          availableTools = await getAllTools(request.agentId);
        } catch (error) {
          console.warn('Failed to load tools:', error);
        }

        // Use Ollama with Qwen2.5:7b-instruct
        const ollama = createOllama({
          baseURL: 'http://localhost:11434/api',
        });

        // Convert tools to Vercel AI SDK format
        const aiTools = formatToolsForAI(availableTools);

        console.log('🔧 Using Vercel AI SDK with Ollama (Qwen3:latest) for native tool calling');
        console.log('🔧 Tools available:', Object.keys(aiTools));

        const result = await streamText({
          model: ollama('qwen3:latest') as any,
          messages: request.messages,
          tools: aiTools,
          temperature: 0.7,
        });

        // Return response with Vercel AI SDK's native tool calls
        const toolCalls = await result.toolCalls;
        return {
          success: true,
          content: 'Response generated successfully',
          toolCalls: toolCalls?.map(call => ({
            name: call.toolName,
            arguments: (call as any).args || (call as any).arguments || {},
          })),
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
        // Fetch tools directly from the agent router endpoint
        console.log('🔧 Fetching tools from /agents/tools...');
        const response = await fetch('http://localhost:8080/agents/tools');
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

// Helper function to format tools for Vercel AI SDK
function formatToolsForAI(tools: Tool[]): Record<string, any> {
  const toolSet: Record<string, any> = {};
  tools.forEach(tool => {
    toolSet[tool.id] = {
      type: 'function' as const,
      name: tool.id,
      description: tool.description,
      parameters: tool.inputSchema || {},
    };
  });
  return toolSet;
}
