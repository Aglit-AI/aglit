/**
 * Memory Hooks
 *
 * React Query hooks for managing app and website memories.
 * Uses executeTool to interact with the consolidated system memory tools.
 * Memories are agent-scoped.
 */

import { EntityMemory } from '@aglit-ai/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { executeTool } from './useToolsAPI';

// Query Keys - now include agentId for proper cache invalidation
const memoryKeys = {
  all: ['memories'] as const,
  agent: (agentId: string) => [...memoryKeys.all, 'agent', agentId] as const,
  apps: (agentId: string) => [...memoryKeys.agent(agentId), 'apps'] as const,
  appList: (agentId: string) => [...memoryKeys.apps(agentId), 'list'] as const,
  appDetail: (agentId: string, appId: string) =>
    [...memoryKeys.apps(agentId), 'detail', appId] as const,
  websites: (agentId: string) => [...memoryKeys.agent(agentId), 'websites'] as const,
  websiteList: (agentId: string) => [...memoryKeys.websites(agentId), 'list'] as const,
  websiteDetail: (agentId: string, domain: string) =>
    [...memoryKeys.websites(agentId), 'detail', domain] as const,
};

// =============================================================================
// App Memory Types
// =============================================================================

export interface AppMemoriesResponse {
  memories: Record<string, EntityMemory[]>;
  total: number;
}

export interface AppMemoryDetailResponse {
  appId: string;
  memories: EntityMemory[];
}

// =============================================================================
// Website Memory Types
// =============================================================================

export interface WebsiteMemoriesResponse {
  memories: Record<string, EntityMemory[]>;
  total: number;
}

export interface WebsiteMemoryDetailResponse {
  domain: string;
  memories: EntityMemory[];
}

// =============================================================================
// App Memory Hooks
// =============================================================================

/**
 * Hook to list all app memories for an agent
 */
export function useAppMemories(agentId: string | null) {
  return useQuery({
    queryKey: agentId ? memoryKeys.appList(agentId) : ['memories', 'disabled'],
    queryFn: async (): Promise<AppMemoriesResponse> => {
      if (!agentId) {
        return { memories: {}, total: 0 };
      }

      const result = await executeTool({
        toolName: 'p1_memory',
        args: { action: 'list' as const, type: 'app' as const, agentId },
        x_aglit_ai_tool_reason: `UI: List all app memories for agent ${agentId}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to list app memories');
      }

      return result.data as unknown as AppMemoriesResponse;
    },
    enabled: !!agentId,
    staleTime: 30 * 1000,
  });
}

/**
 * Hook to get memories for a specific app within an agent
 */
export function useAppMemoriesForApp(agentId: string | null, appId: string | null) {
  return useQuery({
    queryKey: agentId && appId ? memoryKeys.appDetail(agentId, appId) : ['memories', 'disabled'],
    queryFn: async (): Promise<AppMemoryDetailResponse> => {
      if (!agentId || !appId) {
        return { appId: '', memories: [] };
      }

      const result = await executeTool({
        toolName: 'p1_memory',
        args: { action: 'get' as const, type: 'app' as const, agentId, appId },
        x_aglit_ai_tool_reason: `UI: Get memories for app ${appId}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to get app memories');
      }

      return result.data as unknown as AppMemoryDetailResponse;
    },
    enabled: !!agentId && !!appId,
    staleTime: 30 * 1000,
  });
}

/**
 * Hook to create a new app memory within an agent
 */
export function useCreateAppMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      agentId,
      appId,
      content,
    }: {
      agentId: string;
      appId: string;
      content: string;
    }): Promise<EntityMemory> => {
      const result = await executeTool({
        toolName: 'p1_memory',
        args: { action: 'create' as const, type: 'app' as const, agentId, appId, content },
        x_aglit_ai_tool_reason: `UI: Create memory for app ${appId}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to create app memory');
      }

      const data = result.data as unknown as { success: boolean; memory: EntityMemory };
      return data.memory;
    },
    onSuccess: (_memory, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.appList(variables.agentId) });
      queryClient.invalidateQueries({
        queryKey: memoryKeys.appDetail(variables.agentId, variables.appId),
      });
    },
  });
}

/**
 * Hook to update an app memory within an agent
 */
export function useUpdateAppMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      agentId,
      appId,
      memoryId,
      content,
    }: {
      agentId: string;
      appId: string;
      memoryId: string;
      content: string;
    }): Promise<EntityMemory | null> => {
      const result = await executeTool({
        toolName: 'p1_memory',
        args: {
          action: 'update' as const,
          type: 'app' as const,
          agentId,
          appId,
          memoryId,
          content,
        },
        x_aglit_ai_tool_reason: `UI: Update memory ${memoryId} for app ${appId}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to update app memory');
      }

      const data = result.data as unknown as { success: boolean; memory?: EntityMemory };
      return data.memory || null;
    },
    onSuccess: (_memory, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.appList(variables.agentId) });
      queryClient.invalidateQueries({
        queryKey: memoryKeys.appDetail(variables.agentId, variables.appId),
      });
    },
  });
}

/**
 * Hook to delete an app memory within an agent
 */
export function useDeleteAppMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      agentId,
      appId,
      memoryId,
    }: {
      agentId: string;
      appId: string;
      memoryId: string;
    }): Promise<boolean> => {
      const result = await executeTool({
        toolName: 'p1_memory',
        args: { action: 'delete' as const, type: 'app' as const, agentId, appId, memoryId },
        x_aglit_ai_tool_reason: `UI: Delete memory ${memoryId} for app ${appId}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to delete app memory');
      }

      const data = result.data as unknown as { success: boolean };
      return data.success;
    },
    onSuccess: (_success, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.appList(variables.agentId) });
      queryClient.invalidateQueries({
        queryKey: memoryKeys.appDetail(variables.agentId, variables.appId),
      });
    },
  });
}

// =============================================================================
// Website Memory Hooks
// =============================================================================

/**
 * Hook to list all website memories for an agent
 */
export function useWebsiteMemories(agentId: string | null) {
  return useQuery({
    queryKey: agentId ? memoryKeys.websiteList(agentId) : ['memories', 'disabled'],
    queryFn: async (): Promise<WebsiteMemoriesResponse> => {
      if (!agentId) {
        return { memories: {}, total: 0 };
      }

      const result = await executeTool({
        toolName: 'p1_memory',
        args: { action: 'list' as const, type: 'website' as const, agentId },
        x_aglit_ai_tool_reason: `UI: List all website memories for agent ${agentId}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to list website memories');
      }

      return result.data as unknown as WebsiteMemoriesResponse;
    },
    enabled: !!agentId,
    staleTime: 30 * 1000,
  });
}

/**
 * Hook to get memories for a specific website domain within an agent
 */
export function useWebsiteMemoriesForDomain(agentId: string | null, domain: string | null) {
  return useQuery({
    queryKey:
      agentId && domain ? memoryKeys.websiteDetail(agentId, domain) : ['memories', 'disabled'],
    queryFn: async (): Promise<WebsiteMemoryDetailResponse> => {
      if (!agentId || !domain) {
        return { domain: '', memories: [] };
      }

      const result = await executeTool({
        toolName: 'p1_memory',
        args: { action: 'get' as const, type: 'website' as const, agentId, domain },
        x_aglit_ai_tool_reason: `UI: Get memories for domain ${domain}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to get website memories');
      }

      return result.data as unknown as WebsiteMemoryDetailResponse;
    },
    enabled: !!agentId && !!domain,
    staleTime: 30 * 1000,
  });
}

/**
 * Hook to create a new website memory within an agent
 */
export function useCreateWebsiteMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      agentId,
      domain,
      content,
    }: {
      agentId: string;
      domain: string;
      content: string;
    }): Promise<EntityMemory> => {
      const result = await executeTool({
        toolName: 'p1_memory',
        args: { action: 'create' as const, type: 'website' as const, agentId, domain, content },
        x_aglit_ai_tool_reason: `UI: Create memory for domain ${domain}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to create website memory');
      }

      const data = result.data as unknown as { success: boolean; memory: EntityMemory };
      return data.memory;
    },
    onSuccess: (_memory, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.websiteList(variables.agentId) });
      queryClient.invalidateQueries({
        queryKey: memoryKeys.websiteDetail(variables.agentId, variables.domain),
      });
    },
  });
}

/**
 * Hook to update a website memory within an agent
 */
export function useUpdateWebsiteMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      agentId,
      domain,
      memoryId,
      content,
    }: {
      agentId: string;
      domain: string;
      memoryId: string;
      content: string;
    }): Promise<EntityMemory | null> => {
      const result = await executeTool({
        toolName: 'p1_memory',
        args: {
          action: 'update' as const,
          type: 'website' as const,
          agentId,
          domain,
          memoryId,
          content,
        },
        x_aglit_ai_tool_reason: `UI: Update memory ${memoryId} for domain ${domain}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to update website memory');
      }

      const data = result.data as unknown as { success: boolean; memory?: EntityMemory };
      return data.memory || null;
    },
    onSuccess: (_memory, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.websiteList(variables.agentId) });
      queryClient.invalidateQueries({
        queryKey: memoryKeys.websiteDetail(variables.agentId, variables.domain),
      });
    },
  });
}

/**
 * Hook to delete a website memory within an agent
 */
export function useDeleteWebsiteMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      agentId,
      domain,
      memoryId,
    }: {
      agentId: string;
      domain: string;
      memoryId: string;
    }): Promise<boolean> => {
      const result = await executeTool({
        toolName: 'p1_memory',
        args: { action: 'delete' as const, type: 'website' as const, agentId, domain, memoryId },
        x_aglit_ai_tool_reason: `UI: Delete memory ${memoryId} for domain ${domain}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to delete website memory');
      }

      const data = result.data as unknown as { success: boolean };
      return data.success;
    },
    onSuccess: (_success, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.websiteList(variables.agentId) });
      queryClient.invalidateQueries({
        queryKey: memoryKeys.websiteDetail(variables.agentId, variables.domain),
      });
    },
  });
}
