import { create } from 'zustand';
import api from '../hooks/api';

export interface AgentStatus {
  isOnline: boolean;
  lastHeartbeat?: string;
}

interface AgentStatusState {
  // State
  statusCache: Record<string, AgentStatus>;
  isPolling: boolean;
  pollingInterval: NodeJS.Timeout | null;

  // Actions
  getAgentStatus: (agentId: string) => AgentStatus | null;
  startPolling: (agentIds: string[]) => void;
  stopPolling: () => void;
  refreshAgent: (agentId: string) => Promise<void>;
  refreshAllAgents: (agentIds: string[]) => Promise<void>;

  // Internal actions
  setAgentStatus: (agentId: string, status: AgentStatus) => void;
  updateMultipleStatuses: (statusMap: Record<string, AgentStatus>) => void;
}

export const useAgentStatusStore = create<AgentStatusState>((set, get) => ({
  // Initial state
  statusCache: {},
  isPolling: false,
  pollingInterval: null,

  // Get current cached status for an agent
  getAgentStatus: (agentId: string) => {
    const { statusCache } = get();
    return statusCache[agentId] || null;
  },

  // Start polling for agent statuses
  startPolling: (agentIds: string[]) => {
    const { isPolling, pollingInterval } = get();

    if (isPolling || agentIds.length === 0) return;

    // Clear any existing interval
    if (pollingInterval) {
      clearInterval(pollingInterval);
    }

    set({ isPolling: true });

    // Poll immediately
    get().refreshAllAgents(agentIds);

    // Set up interval for continuous polling
    const interval = setInterval(() => {
      get().refreshAllAgents(agentIds);
    }, 60000); // Every 60 seconds

    set({ pollingInterval: interval });
  },

  // Stop polling
  stopPolling: () => {
    const { pollingInterval } = get();

    if (pollingInterval) {
      clearInterval(pollingInterval);
    }

    set({
      isPolling: false,
      pollingInterval: null
    });
  },

  // Refresh status for a specific agent
  refreshAgent: async (agentId: string) => {
    try {
      const status = await api.call<AgentStatus>({
        method: 'GET',
        path: `/agents/${agentId}/status`
      });

      get().setAgentStatus(agentId, status);
    } catch (error) {
      console.warn(`Failed to refresh agent status for ${agentId}:`, error);
    }
  },

  // Refresh statuses for multiple agents in a batch
  refreshAllAgents: async (agentIds: string[]) => {
    if (agentIds.length === 0) return;

    try {
      const statusMap = await api.call<Record<string, AgentStatus>>({
        method: 'POST',
        path: '/agents/status/batch',
        body: { agentIds }
      });

      get().updateMultipleStatuses(statusMap);
    } catch (error) {
      console.warn('Failed to refresh agent statuses:', error);
    }
  },

  // Set status for a single agent
  setAgentStatus: (agentId: string, status: AgentStatus) => {
    set(state => ({
      statusCache: {
        ...state.statusCache,
        [agentId]: status
      }
    }));
  },

  // Update multiple agent statuses at once
  updateMultipleStatuses: (statusMap: Record<string, AgentStatus>) => {
    set(state => ({
      statusCache: {
        ...state.statusCache,
        ...statusMap
      }
    }));
  }
}));