import { agentSettingsAction } from '../components/settings/agent-settings-action';
import { useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { getRuntimeAPI } from '../api/runtime-api';
import { getRemoteRuntime } from '../config/remote-runtime';
import { requireTouchId, shouldRequireTouchId } from '../utils/touchId';
import { useAgentStore } from '../stores/agentStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import type { ApiAgent } from '../types/api';
import {
  buildAgentCacheScope, buildAgentListQueryKey, buildAgentScopedDetailQueryKey,
  type AgentCacheScope,
} from '../utils/remoteResourceCacheKeys';
export { buildAgentCacheScope, type AgentCacheScope } from '../utils/remoteResourceCacheKeys';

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
  const remoteDeviceId = useRemoteScopeStore(state => state.deviceId);
  const remoteCacheEpoch = useRemoteScopeStore(state => state.cacheEpoch);
  const remoteEnabled = typeof window !== 'undefined' && getRemoteRuntime().enabled;

  return useMemo<AgentCacheScope>(() => {
    return buildAgentCacheScope({
      remoteEnabled,
      authEpoch: remoteCacheEpoch,
      deviceId: remoteDeviceId,
    });
  }, [remoteCacheEpoch, remoteDeviceId, remoteEnabled]);
};

// Hook to update an agent with cache invalidation
// Syncs with Zustand store for consistency
export function useUpdateAgent() {
  const queryClient = useQueryClient();
  const cacheScope = useAgentCacheScope();
  const upsertAgentFromConfig = useAgentStore(state => state.upsertAgentFromConfig);

  return useMutation<ApiAgent, Error, { employeeId: string; updates: { name?: string; systemPrompt?: string } }>({
    mutationFn: async ({ employeeId, updates }): Promise<ApiAgent> => {
      if (shouldRequireTouchId()) {
        const result = await requireTouchId('Save agent');
        if (!result.success) {
          throw new Error('Touch ID is required to save agent changes.');
        }
      }
      const unexpected = Object.keys(updates).filter(key => key !== 'name' && key !== 'systemPrompt');
      if (unexpected.length) throw new Error('Only name and system prompt can be edited here');
      const api = getRuntimeAPI();
      if (updates.name !== undefined) {
        await agentSettingsAction('name',employeeId,{name:updates.name});
      }
      if (updates.systemPrompt !== undefined) {
        await agentSettingsAction('prompt',employeeId,{system_prompt:updates.systemPrompt});
      }
      const agent = await api.getAgent(employeeId);
      if (!agent) throw new Error('Employee settings could not be read back');
      return agent;

    },
    onSuccess: (data, { employeeId }) => {
      if (cacheScope[0] === 'local') {
        upsertAgentFromConfig(data);
      }

      // Update the specific agent cache
      queryClient.setQueryData(agentKeys.scopedDetail(employeeId, cacheScope), data);

      // Invalidate the agent list if it exists
      queryClient.invalidateQueries({ queryKey: agentKeys.lists() });
    },
  });
}
