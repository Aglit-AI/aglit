import { useCallback, useState } from 'react';

import type { AgentToolContext } from '@aglit-ai/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { typedApi } from '../api/typed-api';
import { executeTool } from './useToolsAPI';
import { ensureAgentName } from '../utils/agentName';
import type {
  ApiAgent,
  ApiAgentMemoriesResponse,
  ApiCreateAgentRequest,
  ApiUpdateAgentRequest,
} from '../types/api';

// Query keys for caching
export const agentKeys = {
  all: ['agents'] as const,
  lists: () => [...agentKeys.all, 'list'] as const,
  list: (filters: string) => [...agentKeys.lists(), { filters }] as const,
  details: () => [...agentKeys.all, 'detail'] as const,
  detail: (id: string) => [...agentKeys.details(), id] as const,
};

export type AgentMemoriesResponse = ApiAgentMemoriesResponse;

export async function fetchAgentMemories(agentId: string): Promise<ApiAgentMemoriesResponse> {
  return await typedApi.get('/agents/{agentId}/memories', { params: { agentId } });
}

export async function updateAgentMemories(
  agentId: string,
  text: string
): Promise<ApiAgentMemoriesResponse> {
  return await typedApi.put('/agents/{agentId}/memories', { text }, { params: { agentId } });
}

export async function deleteAgentMemories(agentId: string): Promise<ApiAgentMemoriesResponse> {
  return await typedApi.delete('/agents/{agentId}/memories', { params: { agentId } });
}

// Hook to get all agents with caching
export function useAgents() {
  return useQuery({
    queryKey: agentKeys.lists(),
    queryFn: async (): Promise<ApiAgent[]> => {
      const response = await typedApi.get('/agents');
      return response.agents ?? [];
    },
    enabled:
      typeof window === 'undefined' ||
      ((window as any).__CHAT_MODE__ !== 'public' &&
        !/public-chats|remote-access\/user\/chat|remote-access\/public/i.test(
          window.location?.pathname ?? ''
        )),
    staleTime: 5 * 60 * 1000, // 5 minutes
    // Avoid aggressive refetches; poll occasionally when list is empty
    refetchInterval: data => (!data || (Array.isArray(data) && data.length === 0) ? 10_000 : false),
    refetchOnWindowFocus: false,
  });
}

// Hook to create a new agent with cache invalidation
export function useCreateAgent() {
  const queryClient = useQueryClient();

  return useMutation<ApiAgent, Error, ApiCreateAgentRequest>({
    mutationFn: async (agentData): Promise<ApiAgent> => {
      const payload: ApiCreateAgentRequest = {
        ...agentData,
        name: ensureAgentName(agentData.name),
      };
      return await typedApi.post('/agents', payload);
    },
    onSuccess: data => {
      // Optimistically add the new agent to the list cache immediately
      // This ensures the UI can select it right away without waiting for refetch
      queryClient.setQueryData<ApiAgent[]>(agentKeys.lists(), oldData => {
        if (!oldData) return [data];
        // Add new agent if not already present
        if (oldData.some(agent => agent.id === data.id)) return oldData;
        return [...oldData, data];
      });

      // Set the new agent in the detail cache
      queryClient.setQueryData(agentKeys.detail(data.id), data);

      // Also invalidate to ensure we get any server-side changes
      queryClient.invalidateQueries({ queryKey: agentKeys.lists() });
    },
  });
}

// Hook to update an agent with cache invalidation
export function useUpdateAgent() {
  const queryClient = useQueryClient();

  return useMutation<ApiAgent, Error, { agentId: string; updates: ApiUpdateAgentRequest }>({
    mutationFn: async ({ agentId, updates }): Promise<ApiAgent> => {
      return await typedApi.put('/agents/{agentId}', updates, { params: { agentId } });
    },
    onSuccess: (data, { agentId }) => {
      // Update the specific agent cache
      queryClient.setQueryData(agentKeys.detail(agentId), data);

      // Invalidate the agent list if it exists
      queryClient.invalidateQueries({ queryKey: agentKeys.lists() });
    },
  });
}

// Hook to delete an agent with cache invalidation
export function useDeleteAgent() {
  const queryClient = useQueryClient();

  return useMutation<void, Error, string>({
    mutationFn: async (agentId: string): Promise<void> => {
      const result = await executeTool({
        toolName: 'p1_system_agent',
        args: { action: 'delete', agentId },
        agentId,
        reason: 'UI: Delete agent',
      });

      if (result.isError) {
        throw new Error(result.error || 'Failed to delete agent');
      }
    },
    onSuccess: (_: void, agentId: string) => {
      // Remove the specific agent from cache
      queryClient.removeQueries({ queryKey: agentKeys.detail(agentId) });

      // Invalidate the agent list to trigger a refetch
      queryClient.invalidateQueries({ queryKey: agentKeys.lists() });
    },
  });
}

// Simple hook to get a single agent by ID
export function useGetAgent(agentId: string) {
  return useQuery({
    queryKey: agentKeys.detail(agentId),
    queryFn: async (): Promise<ApiAgent> => {
      return await typedApi.get('/agents/{agentId}', { params: { agentId } });
    },
    staleTime: 5 * 60 * 1000, // 5 minutes
    enabled: !!agentId, // Only run if agentId is provided
  });
}

// ============================================================================
// Agent Tool Management Hooks
// ============================================================================

// Hook to update agent tools configuration
export function useUpdateAgentTools() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateAgentTools = useCallback(
    async (
      agentId: string,
      toolIds: string[],
      toolIdToAgentSpecificToolContext: Record<string, AgentToolContext> = {},
      options?: { toolTimeoutSeconds?: number | null; memoryEnabled?: boolean }
    ): Promise<ApiAgent> => {
      try {
        setLoading(true);
        setError(null);
        const payload: ApiUpdateAgentRequest = {
          toolIds,
          // Cast to API type - AgentToolContext extends the API schema type with additional runtime properties
          toolIdToAgentSpecificToolContext: toolIdToAgentSpecificToolContext as ApiUpdateAgentRequest['toolIdToAgentSpecificToolContext'],
          ...(options && options.toolTimeoutSeconds !== undefined
            ? {
                toolTimeoutSeconds: options.toolTimeoutSeconds,
              }
            : {}),
          ...(options && options.memoryEnabled !== undefined
            ? {
                memoryEnabled: options.memoryEnabled,
              }
            : {}),
        };

        return await typedApi.put('/agents/{agentId}', payload, {
          params: { agentId },
        });
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unknown error');
        throw err;
      } finally {
        setLoading(false);
      }
    },
    []
  );

  return {
    updateAgentTools,
    loading,
    error,
  };
}
