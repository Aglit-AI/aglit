import { useCallback, useState } from 'react';

import type {
  AgentConfig,
  AgentContextsResponse,
  AgentToolContext,
  AgentToolsListResponse,
} from '@aglit-ai/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import api from './api';
import { ensureAgentName } from '../utils/agentName';

// Query keys for caching
const agentKeys = {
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
      ((window as any).__PUBLIC_CHAT_MODE__ !== true &&
        !/public-chats|remote-access\/user\/chat|remote-access\/public/i.test(
          window.location?.pathname ?? ''
        )),
    staleTime: 5 * 60 * 1000, // 5 minutes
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
      // Invalidate the agent list to trigger a refetch
      queryClient.invalidateQueries({ queryKey: agentKeys.lists() });

      // Set the new agent in the cache
      queryClient.setQueryData(agentKeys.detail(data.id), data);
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
      await api.call({
        method: 'DELETE',
        path: '/agents/:agentId',
        params: { agentId },
      });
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
      options?: { toolTimeoutSeconds?: number | null }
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

// Hook to execute a tool on a specific agent
function useExecuteAgentTool() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

        const response = await callApi(`/agents/${agentId}/tools/execute`, {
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

  return {
    executeAgentTool,
    loading,
    error,
  };
}

// Hook to get agent tools list
function useGetAgentTools() {
  const [agentTools, setAgentTools] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getAgentTools = useCallback(
    async (agentId: string): Promise<AgentToolsListResponse['tools']> => {
      try {
        setLoading(true);
        setError(null);
        // Use the agent endpoint to get complete agent data including tools
        const response = await callApi<any>(`/agents/${agentId}`);
        const tools = response.tools || [];
        setAgentTools(tools.map((t: any) => t.name || t.id));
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

  return {
    getAgentTools,
    agentTools,
    loading,
    error,
  };
}

// Hook to get agent contexts
function useGetAgentContexts() {
  const [agentContexts, setAgentContexts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getAgentContexts = useCallback(async (agentId: string): Promise<Record<string, string>> => {
    try {
      setLoading(true);
      setError(null);
      const response = await callApi<AgentContextsResponse>(`/agents/${agentId}/contexts`);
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

  return {
    getAgentContexts,
    agentContexts,
    loading,
    error,
  };
}
