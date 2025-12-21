import { useCallback, useState } from 'react';

import type { AgentConfig, AgentToolContext } from '@aglit-ai/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import api from './api';
import { executeTool } from './useToolsAPI';
import { ensureAgentName } from '../utils/agentName';

// Query keys for caching
export const agentKeys = {
  all: ['agents'] as const,
  lists: () => [...agentKeys.all, 'list'] as const,
  list: (filters: string) => [...agentKeys.lists(), { filters }] as const,
  details: () => [...agentKeys.all, 'detail'] as const,
  detail: (id: string) => [...agentKeys.details(), id] as const,
};

// Helper function to make unified API requests
const callApi = async <T = any>(url: string, options?: RequestInit): Promise<T> => {
  const method = (options?.method || 'GET').toUpperCase();
  const rawBody = options?.body;
  let body: unknown;

  if (typeof rawBody === 'string') {
    body = rawBody ? JSON.parse(rawBody) : undefined;
  } else if (rawBody === undefined) {
    body = undefined;
  } else {
    body = rawBody;
  }

  if (body instanceof FormData) {
    throw new Error('callApi does not support FormData bodies');
  }

  return api.call<T>({ method, path: url, body });
};

export interface AgentMemoriesResponse {
  text: string | null;
  updatedAt: string | null;
  sizeBytes: number;
  byteLimit: number;
  memoryEnabled: boolean;
}

export async function fetchAgentMemories(agentId: string): Promise<AgentMemoriesResponse> {
  return await api.call<AgentMemoriesResponse>({
    method: 'GET',
    path: '/agents/:agentId/memories',
    params: { agentId },
  });
}

export async function updateAgentMemories(
  agentId: string,
  text: string
): Promise<AgentMemoriesResponse> {
  return await api.call<AgentMemoriesResponse>({
    method: 'PUT',
    path: '/agents/:agentId/memories',
    params: { agentId },
    body: { text },
  });
}

export async function deleteAgentMemories(agentId: string): Promise<AgentMemoriesResponse> {
  return await api.call<AgentMemoriesResponse>({
    method: 'DELETE',
    path: '/agents/:agentId/memories',
    params: { agentId },
  });
}

// Hook to get all agents with caching
export function useAgents() {
  return useQuery({
    queryKey: agentKeys.lists(),
    queryFn: async (): Promise<AgentConfig[]> => {
      const response = await callApi<{ agents: AgentConfig[] }>('/agents');
      return response.agents;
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

  return useMutation({
    mutationFn: async (agentData: {
      name: string;
      systemPrompt: string;
      toolIds?: string[];
      shortDescription?: string;
      categories?: string[];
      securityConfig?: any;
      examplePhrases?: any[];
    }): Promise<AgentConfig> => {
      const payload = {
        ...agentData,
        name: ensureAgentName(agentData.name),
      };
      return await callApi<AgentConfig>('/agents', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },
    onSuccess: data => {
      // Optimistically add the new agent to the list cache immediately
      // This ensures the UI can select it right away without waiting for refetch
      queryClient.setQueryData<AgentConfig[]>(agentKeys.lists(), oldData => {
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

  return useMutation({
    mutationFn: async ({
      agentId,
      updates,
    }: {
      agentId: string;
      updates: Partial<AgentConfig>;
    }): Promise<AgentConfig> => {
      return await callApi<AgentConfig>(`/agents/${agentId}`, {
        method: 'PUT',
        body: JSON.stringify(updates),
      });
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

  return useMutation({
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
    onSuccess: (_, agentId) => {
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
    queryFn: async (): Promise<AgentConfig> => {
      return await callApi<AgentConfig>(`/agents/${agentId}`);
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
      toolIdToAgentSpecificToolContext: Partial<Record<string, AgentToolContext>> = {},
      options?: { toolTimeoutSeconds?: number | null; memoryEnabled?: boolean }
    ): Promise<AgentConfig> => {
      try {
        setLoading(true);
        setError(null);
        const payload: Partial<AgentConfig> = {
          toolIds: toolIds as AgentConfig['toolIds'],
          toolIdToAgentSpecificToolContext,
          ...(options && options.toolTimeoutSeconds !== undefined
            ? {
                toolTimeoutSeconds: options.toolTimeoutSeconds as AgentConfig['toolTimeoutSeconds'],
              }
            : {}),
          ...(options && options.memoryEnabled !== undefined
            ? {
                memoryEnabled: options.memoryEnabled,
              }
            : {}),
        };

        const response = await callApi<AgentConfig>(`/agents/${agentId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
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

  return {
    updateAgentTools,
    loading,
    error,
  };
}
