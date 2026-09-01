import { useCallback, useMemo, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { executeTool } from './useToolsAPI';
import { getRemoteSessionToken } from '../config/api-auth-storage';
import { isRemoteAccessPagePath } from '../config/api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { isCanonicalRemoteDeviceSurfacePath } from '../utils/remoteSurfaceScope';
import { requireTouchId, shouldRequireTouchId } from '../utils/touchId';
import { ensureAgentName } from '../utils/agentName';
import { useAgentStore } from '../stores/agentStore';
import { useDocumentVisibility } from './useDocumentVisibility';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import type { AgentToolContext } from '../stores/agentStore';
import type {
  ApiAgent,
  ApiAgentMemoriesResponse,
  ApiCreateAgentRequest,
  ApiUpdateAgentRequest,
} from '../types/api';
import {
  buildAgentCacheScope,
  buildAgentListQueryKey,
  buildAgentScopedDetailQueryKey,
  type AgentCacheScope,
} from '../utils/remoteResourceCacheKeys';

export { buildAgentCacheScope, type AgentCacheScope } from '../utils/remoteResourceCacheKeys';

const stripNulls = <T extends Record<string, unknown>>(value: T): T => {
  const cleaned: Record<string, unknown> = {};
  Object.entries(value).forEach(([key, entry]) => {
    if (entry !== null) {
      cleaned[key] = entry;
    }
  });
  return cleaned as T;
};

// Query keys for caching
export const agentKeys = {
  all: ['agents'] as const,
  lists: () => [...agentKeys.all, 'list'] as const,
  list: buildAgentListQueryKey,
  details: () => [...agentKeys.all, 'detail'] as const,
  detail: (id: string) => [...agentKeys.details(), id] as const,
  scopedDetail: buildAgentScopedDetailQueryKey,
};

const useAgentCacheScope = (): AgentCacheScope => {
  const remoteWorkspaceId = useRemoteScopeStore(state => state.workspaceId);
  const remoteDeviceId = useRemoteScopeStore(state => state.deviceId);
  const remoteCacheEpoch = useRemoteScopeStore(state => state.cacheEpoch);
  const remoteEnabled = typeof window !== 'undefined' && getRemoteRuntime().enabled;

  return useMemo<AgentCacheScope>(() => {
    return buildAgentCacheScope({
      remoteEnabled,
      authEpoch: remoteCacheEpoch,
      deviceId: remoteDeviceId,
      workspaceId: remoteWorkspaceId,
    });
  }, [remoteCacheEpoch, remoteDeviceId, remoteEnabled, remoteWorkspaceId]);
};

export type AgentMemoriesResponse = ApiAgentMemoriesResponse;

export async function fetchAgentMemories(agentId: string): Promise<ApiAgentMemoriesResponse> {
  const result = await executeTool({
    toolName: 'p1_agent',
    args: { action: 'get_memories', agentId },
    x_aglit_ai_tool_reason: `UI: Get agent memories for ${agentId}`,
  });
  if (!result.success || !result.data?.memories) {
    throw new Error(result.error || 'Failed to get agent memories');
  }
  return result.data.memories as ApiAgentMemoriesResponse;
}

export async function updateAgentMemories(
  agentId: string,
  text: string
): Promise<ApiAgentMemoriesResponse> {
  if (shouldRequireTouchId()) {
    const result = await requireTouchId('Save agent memories');
    if (!result.success) {
      throw new Error('Touch ID is required to save agent memories.');
    }
  }
  const result = await executeTool({
    toolName: 'p1_agent',
    args: { action: 'update_memories', agentId, memoryText: text },
    x_aglit_ai_tool_reason: `UI: Update agent memories for ${agentId}`,
  });
  if (!result.success || !result.data?.memories) {
    throw new Error(result.error || 'Failed to update agent memories');
  }
  return result.data.memories as ApiAgentMemoriesResponse;
}

export async function deleteAgentMemories(agentId: string): Promise<ApiAgentMemoriesResponse> {
  const result = await executeTool({
    toolName: 'p1_agent',
    args: { action: 'clear_memories', agentId },
    x_aglit_ai_tool_reason: `UI: Clear agent memories for ${agentId}`,
  });
  if (!result.success || !result.data?.memories) {
    throw new Error(result.error || 'Failed to clear agent memories');
  }
  return result.data.memories as ApiAgentMemoriesResponse;
}

/**
 * Suggested phrases for an agent (stored separately from agent config).
 * These are dynamic phrases suggested by the agent based on the last session.
 */
export interface SuggestedPhrasesResponse {
  examplePhrases?: Array<{ phrase: string; tags?: string[] }>;
  introductionPhrase?: string;
  /** Session ID that generated these suggestions (for context lookup) */
  sessionId?: string;
  updatedAt?: string;
}

export async function fetchSuggestedPhrases(
  agentId: string
): Promise<SuggestedPhrasesResponse | null> {
  if (typeof window !== 'undefined' && isRemoteAccessPagePath(window.location?.pathname ?? '')) {
    return null;
  }
  const result = await executeTool({
    toolName: 'p1_agent',
    args: { action: 'get_suggested_phrases', agentId },
    x_aglit_ai_tool_reason: `UI: Get suggested phrases for ${agentId}`,
  });
  if (!result.success) {
    console.warn('Failed to fetch suggested phrases:', result.error);
    return null;
  }
  return (result.data?.suggestedPhrases as SuggestedPhrasesResponse) ?? null;
}

const isRemoteControlSurface = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const pathname = window.location?.pathname ?? '';
  if (isCanonicalRemoteDeviceSurfacePath(pathname)) {
    return true;
  }

  try {
    const params = new URLSearchParams(window.location?.search ?? '');
    const surfaceParam = params.get('surface')?.trim().toLowerCase();
    return surfaceParam === 'computer' || surfaceParam === 'terminal';
  } catch {
    return false;
  }
};

// Hook to get all agents with scope-aware caching. The unscoped Zustand snapshot is a local-only
// startup fallback; remote scopes must never seed from it.
export function useAgents() {
  const isDocumentVisible = useDocumentVisibility();
  const zustandAgents = useAgentStore(state => state.agents);
  const remoteRuntime = typeof window === 'undefined' ? null : getRemoteRuntime();
  const remoteWorkspaceId = useRemoteScopeStore(state => state.workspaceId);
  const remoteActiveContext = useRemoteScopeStore(state => state.activeContext);
  const cacheScope = useAgentCacheScope();
  const canUseWorkspaceBootstrapFallback = Boolean(remoteWorkspaceId && remoteActiveContext);
  const canLoadRemoteAgents =
    typeof window === 'undefined' ||
    !remoteRuntime?.enabled ||
    Boolean(getRemoteSessionToken()) ||
    canUseWorkspaceBootstrapFallback;

  return useQuery({
    queryKey: agentKeys.list(cacheScope),
    queryFn: async (): Promise<ApiAgent[]> => {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'list' },
        x_aglit_ai_tool_reason: 'UI: List agents',
      });
      if (result.isError || !result.data) {
        throw new Error(result.error || 'Failed to load agents');
      }
      const agents = (result.data.agents ?? []) as ApiAgent[];
      return agents;
    },
    // Use the unscoped Zustand store only for the local desktop scope.
    initialData:
      cacheScope[0] === 'local' && zustandAgents.length > 0
        ? (zustandAgents as unknown as ApiAgent[])
        : undefined,
    // Always refetch on mount even when we can render an immediate local snapshot.
    // This prevents stale cached agent lists from hiding recently-unhidden system agents.
    initialDataUpdatedAt: 0,
    enabled: isDocumentVisible && canLoadRemoteAgents && !isRemoteControlSurface(),
    staleTime: 5 * 60 * 1000, // 5 minutes
    // Avoid aggressive refetches; poll occasionally when list is empty
    refetchInterval: data =>
      isDocumentVisible && (!data || (Array.isArray(data) && data.length === 0)) ? 10_000 : false,
    refetchOnWindowFocus: false,
  });
}

// Hook to create a new agent with cache invalidation
// Syncs with Zustand store for consistency
export function useCreateAgent() {
  const queryClient = useQueryClient();
  const cacheScope = useAgentCacheScope();
  const upsertAgentFromConfig = useAgentStore(state => state.upsertAgentFromConfig);

  return useMutation<ApiAgent, Error, ApiCreateAgentRequest>({
    mutationFn: async (agentData): Promise<ApiAgent> => {
      if (shouldRequireTouchId()) {
        const result = await requireTouchId('Create agent');
        if (!result.success) {
          throw new Error('Touch ID is required to create an agent.');
        }
      }
      const payload: ApiCreateAgentRequest = stripNulls({
        ...agentData,
        name: ensureAgentName(agentData.name),
      });
      const result = await executeTool({
        toolName: 'p1_agent',
        args: {
          action: 'create' as const,
          name: payload.name,
          systemPrompt: payload.systemPrompt ?? '',
          description: payload.description,
          shortDescription: payload.shortDescription,
          toolIds: payload.toolIds,
          categories: payload.categories,
          examplePhrases: payload.examplePhrases,
          toolTimeoutSeconds: payload.toolTimeoutSeconds ?? undefined,
        },
        x_aglit_ai_tool_reason: 'UI: Create agent',
      });
      if (result.isError || !result.data?.config) {
        throw new Error(result.error || 'Failed to create agent');
      }
      return result.data.config as ApiAgent;
    },
    onSuccess: data => {
      if (cacheScope[0] === 'local') {
        upsertAgentFromConfig(data);
      }

      // Optimistically add the new agent to the list cache immediately
      // This ensures the UI can select it right away without waiting for refetch
      queryClient.setQueryData<ApiAgent[]>(agentKeys.list(cacheScope), oldData => {
        if (!oldData) return [data];
        // Add new agent if not already present
        if (oldData.some(agent => agent.id === data.id)) return oldData;
        return [...oldData, data];
      });

      // Set the new agent in the detail cache
      queryClient.setQueryData(agentKeys.scopedDetail(data.id, cacheScope), data);

      // Also invalidate to ensure we get any server-side changes
      queryClient.invalidateQueries({ queryKey: agentKeys.lists() });
    },
  });
}

// Hook to update an agent with cache invalidation
// Syncs with Zustand store for consistency
export function useUpdateAgent() {
  const queryClient = useQueryClient();
  const cacheScope = useAgentCacheScope();
  const upsertAgentFromConfig = useAgentStore(state => state.upsertAgentFromConfig);

  return useMutation<ApiAgent, Error, { agentId: string; updates: ApiUpdateAgentRequest }>({
    mutationFn: async ({ agentId, updates }): Promise<ApiAgent> => {
      if (shouldRequireTouchId()) {
        const result = await requireTouchId('Save agent');
        if (!result.success) {
          throw new Error('Touch ID is required to save agent changes.');
        }
      }
      const cleanedUpdates = stripNulls({ ...updates });
      const result = await executeTool({
        toolName: 'p1_agent',
        args: {
          action: 'update',
          agentId,
          ...cleanedUpdates,
          // Convert null to undefined for tool input compatibility
          toolTimeoutSeconds: cleanedUpdates.toolTimeoutSeconds ?? undefined,
        },
        x_aglit_ai_tool_reason: 'UI: Update agent',
      });
      if (result.isError || !result.data?.config) {
        throw new Error(result.error || 'Failed to update agent');
      }
      return result.data.config as ApiAgent;
    },
    onSuccess: (data, { agentId }) => {
      if (cacheScope[0] === 'local') {
        upsertAgentFromConfig(data);
      }

      // Update the specific agent cache
      queryClient.setQueryData(agentKeys.scopedDetail(agentId, cacheScope), data);

      // Invalidate the agent list if it exists
      queryClient.invalidateQueries({ queryKey: agentKeys.lists() });
    },
  });
}

// Hook to delete an agent with cache invalidation
// Syncs with Zustand store for consistency
export function useDeleteAgent() {
  const queryClient = useQueryClient();
  const cacheScope = useAgentCacheScope();
  const refreshZustandAgents = useAgentStore(state => state.refreshAgents);

  return useMutation<void, Error, string>({
    mutationFn: async (agentId: string): Promise<void> => {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'delete', agentId },
        x_aglit_ai_tool_reason: 'UI: Delete agent',
      });

      if (result.isError) {
        throw new Error(result.error || 'Failed to delete agent');
      }
    },
    onSuccess: (_: void, agentId: string) => {
      if (cacheScope[0] === 'local') {
        void refreshZustandAgents();
      }

      // Remove the specific agent from cache
      queryClient.removeQueries({ queryKey: agentKeys.scopedDetail(agentId, cacheScope) });

      // Invalidate the agent list to trigger a refetch
      queryClient.invalidateQueries({ queryKey: agentKeys.lists() });
    },
  });
}

// Simple hook to get a single agent by ID
// Uses Zustand store as initial data to avoid "Agent not found" race conditions
export function useGetAgent(agentId: string) {
  const queryClient = useQueryClient();
  const cacheScope = useAgentCacheScope();
  const zustandAgents = useAgentStore(state => state.agents);

  // Find agent in Zustand store as fallback/initial data
  const zustandAgent = zustandAgents.find(a => a.id === agentId);

  return useQuery({
    queryKey: agentKeys.scopedDetail(agentId, cacheScope),
    queryFn: async (): Promise<ApiAgent> => {
      // First check if already in list cache
      const cachedList = queryClient.getQueryData<ApiAgent[]>(agentKeys.list(cacheScope));
      const cachedAgent = cachedList?.find(a => a.id === agentId);
      if (cachedAgent) {
        return cachedAgent;
      }

      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'get', agentId },
        x_aglit_ai_tool_reason: `UI: Get agent ${agentId}`,
      });
      if (result.isError || !result.data?.agent) {
        // If API fails but we have Zustand data, use that
        if (cacheScope[0] === 'local' && zustandAgent) {
          return zustandAgent as unknown as ApiAgent;
        }
        throw new Error(result.error || `Agent not found: ${agentId}`);
      }
      return result.data.agent as ApiAgent;
    },
    // Use Zustand agent as initial data if available
    initialData:
      cacheScope[0] === 'local' && zustandAgent ? (zustandAgent as unknown as ApiAgent) : undefined,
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
        if (shouldRequireTouchId()) {
          const result = await requireTouchId('Save agent tools');
          if (!result.success) {
            throw new Error('Touch ID is required to save agent tools.');
          }
        }
        const payload: ApiUpdateAgentRequest = {
          toolIds,
          // Cast to API type - AgentToolContext extends the API schema type with additional runtime properties
          toolIdToAgentSpecificToolContext:
            toolIdToAgentSpecificToolContext as ApiUpdateAgentRequest['toolIdToAgentSpecificToolContext'],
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

        const result = await executeTool({
          toolName: 'p1_agent',
          args: {
            action: 'update',
            agentId,
            ...payload,
            // Convert null to undefined for tool input compatibility
            toolTimeoutSeconds: payload.toolTimeoutSeconds ?? undefined,
          },
          x_aglit_ai_tool_reason: 'UI: Update agent tools',
        });
        if (result.isError || !result.data?.config) {
          throw new Error(result.error || 'Failed to update agent tools');
        }
        return result.data.config as ApiAgent;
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
