import { useCallback, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  AgentConfig,
  AgentContextsResponse,
  AgentMetadata,
  AgentToolsListResponse,
  AgentToolsResponse,
  ToolName,
} from '../../shared/types/agent-types';
import { getApiUrl } from '../config/api';
import { makeRequest as utilsMakeRequest } from '../utils/toolUtils';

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

// Hook to get all agents with caching
export function useAgents() {
  return useQuery({
    queryKey: agentKeys.lists(),
    queryFn: async (): Promise<AgentConfig[]> => {
      const response = await makeRequest('/agents');
      return response.agents;
    },
    staleTime: 5 * 60 * 1000, // 5 minutes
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
      contextsByTool?: Record<string, string>,
      autoExecuteTools?: Record<string, boolean>,
      toolFlags?: Record<string, Record<string, any>>
    ): Promise<boolean> => {
      try {
        setLoading(true);
        setError(null);
        const response = (await utilsMakeRequest(`/agents/${agentId}/tools`, {
          method: 'PUT',
          body: JSON.stringify({
            toolIds,
            contexts: contextsByTool || {},
            autoExecuteTools: autoExecuteTools || {},
            toolFlags: toolFlags || {},
          }),
        })) as { success?: boolean };
        return !!response?.success;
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
export function useExecuteAgentTool() {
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

        const response = await utilsMakeRequest(`/agents/agents/${agentId}/execute`, {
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
export function useGetAgentTools() {
  const [agentTools, setAgentTools] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getAgentTools = useCallback(
    async (agentId: string): Promise<AgentToolsListResponse['tools']> => {
      try {
        setLoading(true);
        setError(null);
        // Use the agent endpoint to get complete agent data including tools
        const response = (await utilsMakeRequest(`/agents/${agentId}`)) as any;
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
export function useGetAgentContexts() {
  const [agentContexts, setAgentContexts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getAgentContexts = useCallback(async (agentId: string): Promise<Record<string, string>> => {
    try {
      setLoading(true);
      setError(null);
      const response = (await utilsMakeRequest(
        `/agents/${agentId}/contexts`
      )) as AgentContextsResponse;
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
