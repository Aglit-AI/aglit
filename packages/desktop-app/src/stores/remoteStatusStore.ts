import { create } from 'zustand';
import api from '../hooks/api';

interface RemoteStatus {
  remoteAccessEnabled: boolean;
  remoteAccessDomain: string | null;
  tunnelUrl: string | null;
  isActive: boolean;
  tunnelStatus: string | null;
  isOnline: boolean;
  lastHeartbeat: string | null;
  lastUpdated: number;
}

interface RemoteStatusStore {
  // State
  agentStatuses: Record<string, RemoteStatus>;
  isLoading: boolean;
  lastGlobalCheck: number;

  // Actions
  getAgentRemoteStatus: (agentId: string) => RemoteStatus | null;
  refreshAgentStatus: (agentId: string) => Promise<void>;
  refreshAllStatuses: (agentIds: string[]) => Promise<void>;
  hasAnyPublishedAgents: () => boolean;
  clearAgentStatus: (agentId: string) => void;
  clearAllStatuses: () => void;

  // Internal
  setAgentStatus: (agentId: string, status: RemoteStatus) => void;
}

const DEFAULT_STATUS: RemoteStatus = {
  remoteAccessEnabled: false,
  remoteAccessDomain: null,
  tunnelUrl: null,
  isActive: false,
  tunnelStatus: null,
  isOnline: false,
  lastHeartbeat: null,
  lastUpdated: 0,
};

export const useRemoteStatusStore = create<RemoteStatusStore>((set, get) => ({
  // Initial state
  agentStatuses: {},
  isLoading: false,
  lastGlobalCheck: 0,

  // Get cached status or return default
  getAgentRemoteStatus: (agentId: string) => {
    const status = get().agentStatuses[agentId];
    if (!status) return null;

    // Return stale data if it's older than 5 minutes
    const isStale = Date.now() - status.lastUpdated > 5 * 60 * 1000;
    return isStale ? null : status;
  },

  // Refresh single agent status
  refreshAgentStatus: async (agentId: string) => {
    try {
      const response = await api.call<{
        remoteAccessEnabled: boolean;
        remoteAccessDomain: string | null;
        tunnelUrl: string | null;
        isActive: boolean;
        tunnelStatus: string | null;
        isOnline: boolean;
        lastHeartbeat: string | null;
      }>({
        method: 'GET',
        path: `/agents/${agentId}/status`,
      });

      const status: RemoteStatus = {
        remoteAccessEnabled: response.remoteAccessEnabled,
        remoteAccessDomain: response.remoteAccessDomain,
        tunnelUrl: response.tunnelUrl,
        isActive: response.isActive,
        tunnelStatus: response.tunnelStatus,
        isOnline: response.isOnline,
        lastHeartbeat: response.lastHeartbeat,
        lastUpdated: Date.now(),
      };

      get().setAgentStatus(agentId, status);
    } catch (error) {
      console.error(`Failed to refresh status for agent ${agentId}:`, error);

      // Set default status on error to ensure consistent state
      get().setAgentStatus(agentId, {
        ...DEFAULT_STATUS,
        lastUpdated: Date.now(),
      });
    }
  },

  // Refresh all agent statuses
  refreshAllStatuses: async (agentIds: string[]) => {
    set({ isLoading: true });

    try {
      // Refresh all agents in parallel
      await Promise.all(
        agentIds.map(agentId => get().refreshAgentStatus(agentId))
      );

      set({ lastGlobalCheck: Date.now() });
    } finally {
      set({ isLoading: false });
    }
  },

  // Check if any agents are published
  hasAnyPublishedAgents: () => {
    const statuses = Object.values(get().agentStatuses);
    return statuses.some(status => status.remoteAccessEnabled === true);
  },

  // Clear specific agent status
  clearAgentStatus: (agentId: string) => {
    set(state => {
      const newStatuses = { ...state.agentStatuses };
      delete newStatuses[agentId];
      return { agentStatuses: newStatuses };
    });
  },

  // Clear all statuses
  clearAllStatuses: () => {
    set({ agentStatuses: {}, lastGlobalCheck: 0 });
  },

  // Internal setter
  setAgentStatus: (agentId: string, status: RemoteStatus) => {
    set(state => ({
      agentStatuses: {
        ...state.agentStatuses,
        [agentId]: status,
      },
    }));
  },
}));

// Hook for easy access to remote status with auto-refresh
export function useAgentRemoteStatus(agentId: string) {
  const store = useRemoteStatusStore();

  // Get current status or trigger refresh if stale/missing
  const status = store.getAgentRemoteStatus(agentId);

  // Auto-refresh if no cached data
  if (!status && agentId) {
    store.refreshAgentStatus(agentId);
  }

  return status || DEFAULT_STATUS;
}

// Hook for checking if any agents are published
export function useHasPublishedAgents() {
  const store = useRemoteStatusStore();
  return store.hasAnyPublishedAgents();
}
