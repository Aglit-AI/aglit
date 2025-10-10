import { create } from 'zustand';

import api from '../hooks/api';

export interface AgentStatus {
  isOnline: boolean;
  lastHeartbeat?: string;
  remoteMcpEnabled: boolean;
  remoteChatEnabled: boolean;
  remoteAccessDomain: string | null;
  tunnelUrl: string | null;
  isActive: boolean;
  tunnelStatus: string | null;
}

interface AgentStatusState {
  // State that components can subscribe to
  statuses: Record<string, AgentStatus>;
  lastUpdate: number;

  // Actions
  getAgentStatus: (agentId: string) => AgentStatus | null;
  hasAnyPublishedAgents: () => boolean;
  refreshAgent: (agentId: string) => Promise<void>;
  refreshAllAgents: (agentIds: string[]) => Promise<void>;
}

export const useAgentStatusStore = create<AgentStatusState>((set, get) => ({
  // State - fresh on each app start, no persistence to avoid stale data
  statuses: {},
  lastUpdate: 0,

  // Get agent status from current state (synchronous for components)
  getAgentStatus: (agentId: string) => {
    const { statuses } = get();
    return statuses[agentId] || null;
  },

  // Check if any agents are published from current state
  hasAnyPublishedAgents: () => {
    const { statuses } = get();
    const statusList = Object.values(statuses);
    return statusList.some(status => status.remoteMcpEnabled === true || status.remoteChatEnabled === true);
  },

  // Refresh single agent status
  refreshAgent: async (agentId: string) => {
    try {
      const status = await api.call<AgentStatus>({
        method: 'GET',
        path: `/agents/${agentId}/status`,
      });

      set(state => ({
        statuses: {
          ...state.statuses,
          [agentId]: status,
        },
        lastUpdate: Date.now(),
      }));
    } catch (error) {
      console.warn(`❌ [AgentStatusStore] Failed to refresh agent status for ${agentId}:`, error);
    }
  },

  // Refresh multiple agent statuses by calling individual endpoints
  refreshAllAgents: async (agentIds: string[]) => {
    if (agentIds.length === 0) return;

    try {
      // Call individual status endpoints instead of batch
      const statusPromises = agentIds.map(async agentId => {
        const status = await api.call<AgentStatus>({
          method: 'GET',
          path: `/agents/${agentId}/status`,
        });
        return { agentId, status };
      });

      const results = await Promise.all(statusPromises);
      const statusMap: Record<string, AgentStatus> = {};
      results.forEach(({ agentId, status }) => {
        statusMap[agentId] = status;
      });

      set(state => ({
        statuses: {
          ...state.statuses,
          ...statusMap,
        },
        lastUpdate: Date.now(),
      }));
    } catch (error) {
      console.warn('❌ [AgentStatusStore] Failed to refresh agent statuses:', error);
    }
  },
}));
