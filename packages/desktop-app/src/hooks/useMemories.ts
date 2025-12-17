/**
 * Memory Hooks
 *
 * React Query hooks for managing app and website memories.
 * Uses executeTool to interact with the system memory tools.
 */

import { EntityMemory } from '@aglit-ai/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { executeTool } from './useToolsAPI';

// Query Keys
const memoryKeys = {
  all: ['memories'] as const,
  apps: () => [...memoryKeys.all, 'apps'] as const,
  appList: () => [...memoryKeys.apps(), 'list'] as const,
  appDetail: (appId: string) => [...memoryKeys.apps(), 'detail', appId] as const,
  websites: () => [...memoryKeys.all, 'websites'] as const,
  websiteList: () => [...memoryKeys.websites(), 'list'] as const,
  websiteDetail: (domain: string) => [...memoryKeys.websites(), 'detail', domain] as const,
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
 * Hook to list all app memories
 */
export function useAppMemories() {
  return useQuery({
    queryKey: memoryKeys.appList(),
    queryFn: async (): Promise<AppMemoriesResponse> => {
      const result = await executeTool({
        toolName: 'p1_system_list_app_memories',
        reason: 'UI: List all app memories',
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to list app memories');
      }

      return result.data as AppMemoriesResponse;
    },
    staleTime: 30 * 1000,
  });
}

/**
 * Hook to get memories for a specific app
 */
export function useAppMemoriesForApp(appId: string | null) {
  return useQuery({
    queryKey: appId ? memoryKeys.appDetail(appId) : memoryKeys.apps(),
    queryFn: async (): Promise<AppMemoryDetailResponse> => {
      if (!appId) {
        return { appId: '', memories: [] };
      }

      const result = await executeTool({
        toolName: 'p1_system_get_app_memories',
        args: { appId },
        reason: `UI: Get memories for app ${appId}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to get app memories');
      }

      return result.data as AppMemoryDetailResponse;
    },
    enabled: !!appId,
    staleTime: 30 * 1000,
  });
}

/**
 * Hook to create a new app memory
 */
export function useCreateAppMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      appId,
      content,
    }: {
      appId: string;
      content: string;
    }): Promise<EntityMemory> => {
      const result = await executeTool({
        toolName: 'p1_system_create_app_memory',
        args: { appId, content },
        reason: `UI: Create memory for app ${appId}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to create app memory');
      }

      const data = result.data as { success: boolean; memory: EntityMemory };
      return data.memory;
    },
    onSuccess: (_memory, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.appList() });
      queryClient.invalidateQueries({ queryKey: memoryKeys.appDetail(variables.appId) });
    },
  });
}

/**
 * Hook to update an app memory
 */
export function useUpdateAppMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      appId,
      memoryId,
      content,
    }: {
      appId: string;
      memoryId: string;
      content: string;
    }): Promise<EntityMemory | null> => {
      const result = await executeTool({
        toolName: 'p1_system_update_app_memory',
        args: { appId, memoryId, content },
        reason: `UI: Update memory ${memoryId} for app ${appId}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to update app memory');
      }

      const data = result.data as { success: boolean; memory?: EntityMemory };
      return data.memory || null;
    },
    onSuccess: (_memory, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.appList() });
      queryClient.invalidateQueries({ queryKey: memoryKeys.appDetail(variables.appId) });
    },
  });
}

/**
 * Hook to delete an app memory
 */
export function useDeleteAppMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      appId,
      memoryId,
    }: {
      appId: string;
      memoryId: string;
    }): Promise<boolean> => {
      const result = await executeTool({
        toolName: 'p1_system_delete_app_memory',
        args: { appId, memoryId },
        reason: `UI: Delete memory ${memoryId} for app ${appId}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to delete app memory');
      }

      const data = result.data as { success: boolean };
      return data.success;
    },
    onSuccess: (_success, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.appList() });
      queryClient.invalidateQueries({ queryKey: memoryKeys.appDetail(variables.appId) });
    },
  });
}

// =============================================================================
// Website Memory Hooks
// =============================================================================

/**
 * Hook to list all website memories
 */
export function useWebsiteMemories() {
  return useQuery({
    queryKey: memoryKeys.websiteList(),
    queryFn: async (): Promise<WebsiteMemoriesResponse> => {
      const result = await executeTool({
        toolName: 'p1_system_list_website_memories',
        reason: 'UI: List all website memories',
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to list website memories');
      }

      return result.data as WebsiteMemoriesResponse;
    },
    staleTime: 30 * 1000,
  });
}

/**
 * Hook to get memories for a specific website domain
 */
export function useWebsiteMemoriesForDomain(domain: string | null) {
  return useQuery({
    queryKey: domain ? memoryKeys.websiteDetail(domain) : memoryKeys.websites(),
    queryFn: async (): Promise<WebsiteMemoryDetailResponse> => {
      if (!domain) {
        return { domain: '', memories: [] };
      }

      const result = await executeTool({
        toolName: 'p1_system_get_website_memories',
        args: { domain },
        reason: `UI: Get memories for domain ${domain}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to get website memories');
      }

      return result.data as WebsiteMemoryDetailResponse;
    },
    enabled: !!domain,
    staleTime: 30 * 1000,
  });
}

/**
 * Hook to create a new website memory
 */
export function useCreateWebsiteMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      domain,
      content,
    }: {
      domain: string;
      content: string;
    }): Promise<EntityMemory> => {
      const result = await executeTool({
        toolName: 'p1_system_create_website_memory',
        args: { domain, content },
        reason: `UI: Create memory for domain ${domain}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to create website memory');
      }

      const data = result.data as { success: boolean; memory: EntityMemory };
      return data.memory;
    },
    onSuccess: (_memory, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.websiteList() });
      queryClient.invalidateQueries({ queryKey: memoryKeys.websiteDetail(variables.domain) });
    },
  });
}

/**
 * Hook to update a website memory
 */
export function useUpdateWebsiteMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      domain,
      memoryId,
      content,
    }: {
      domain: string;
      memoryId: string;
      content: string;
    }): Promise<EntityMemory | null> => {
      const result = await executeTool({
        toolName: 'p1_system_update_website_memory',
        args: { domain, memoryId, content },
        reason: `UI: Update memory ${memoryId} for domain ${domain}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to update website memory');
      }

      const data = result.data as { success: boolean; memory?: EntityMemory };
      return data.memory || null;
    },
    onSuccess: (_memory, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.websiteList() });
      queryClient.invalidateQueries({ queryKey: memoryKeys.websiteDetail(variables.domain) });
    },
  });
}

/**
 * Hook to delete a website memory
 */
export function useDeleteWebsiteMemory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      domain,
      memoryId,
    }: {
      domain: string;
      memoryId: string;
    }): Promise<boolean> => {
      const result = await executeTool({
        toolName: 'p1_system_delete_website_memory',
        args: { domain, memoryId },
        reason: `UI: Delete memory ${memoryId} for domain ${domain}`,
      });

      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to delete website memory');
      }

      const data = result.data as { success: boolean };
      return data.success;
    },
    onSuccess: (_success, variables) => {
      queryClient.invalidateQueries({ queryKey: memoryKeys.websiteList() });
      queryClient.invalidateQueries({ queryKey: memoryKeys.websiteDetail(variables.domain) });
    },
  });
}
