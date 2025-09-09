import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';

import {
  AgentConfig,
  AgentContextsResponse,
  AgentMetadata,
  AgentToolsResponse,
  ToolName,
} from '../../shared/types/agent-types';
import { getApiUrl } from '../config/api';

// Query keys for caching
export const agentKeys = {
  all: ['agents'] as const,
  lists: () => [...agentKeys.all, 'list'] as const,
  list: (filters: string) => [...agentKeys.lists(), { filters }] as const,
  details: () => [...agentKeys.all, 'detail'] as const,
  detail: (id: string) => [...agentKeys.details(), id] as const,
};

// Helper function to make HTTP requests
const makeRequest = async (url: string, options?: RequestInit) => {
  const response = await fetch(getApiUrl(url), {
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
    ...options,
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }

  return response.json();
};

// Hook to get a single agent with caching
export function useAgent(agentId: string) {
  return useQuery({
    queryKey: agentKeys.detail(agentId),
    queryFn: async (): Promise<AgentConfig> => {
      return await makeRequest(`/agents/${agentId}`);
    },
    staleTime: 5 * 60 * 1000, // 5 minutes
    enabled: !!agentId, // Only run if agentId is provided
  });
}

// Hook to update an agent with cache invalidation
export function useUpdateAgent() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ agentId, updates }: { agentId: string; updates: Partial<AgentConfig> }): Promise<AgentConfig> => {
      return await makeRequest(`/agents/${agentId}`, {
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

// Simple hook to get a single agent by ID
export function useGetAgent(agentId: string) {
  return useQuery({
    queryKey: agentKeys.detail(agentId),
    queryFn: async (): Promise<AgentConfig> => {
      return await makeRequest(`/agents/${agentId}`);
    },
    staleTime: 5 * 60 * 1000, // 5 minutes
    enabled: !!agentId, // Only run if agentId is provided
  });
}
