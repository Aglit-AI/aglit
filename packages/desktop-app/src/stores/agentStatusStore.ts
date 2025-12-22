import { create } from 'zustand';

import { typedApi } from '../api/typed-api';

interface AgentStatus {
  isOnline: boolean;
  lastHeartbeat: string | null;
  remoteMcpEnabled: boolean;
  remotePublicChatEnabled: boolean;
  remotePublicChatDomain: string | null;
  remotePublicChatUrl: string | null;
  tunnelUrl: string | null;
  isActive: boolean;
  tunnelStatus: string | null;
}

const normalizeAgentStatus = (status?: Partial<AgentStatus> | null): AgentStatus => ({
  isOnline: status?.isOnline ?? false,
  lastHeartbeat: status?.lastHeartbeat ?? null,
  remoteMcpEnabled: status?.remoteMcpEnabled ?? false,
  remotePublicChatEnabled: status?.remotePublicChatEnabled ?? false,
  remotePublicChatDomain: status?.remotePublicChatDomain ?? null,
  remotePublicChatUrl: status?.remotePublicChatUrl ?? null,
  tunnelUrl: status?.tunnelUrl ?? null,
  isActive: status?.isActive ?? false,
  tunnelStatus: status?.tunnelStatus ?? null,
});

interface AgentStatusState {
  // State that components can subscribe to
  statuses: Record<string, AgentStatus>;
  lastUpdate: number;

  // Actions
  getAgentStatus: (agentId: string) => AgentStatus | null;
  hasAnyPublishedAgents: () => boolean;
  updateAgentStatus: (agentId: string, updates: Partial<AgentStatus>) => void;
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
    return statusList.some(
      status => status.remoteMcpEnabled === true || status.remotePublicChatEnabled === true
    );
  },

  // Allow targeted updates so UI can react immediately without waiting on backend refresh
  updateAgentStatus: (agentId: string, updates: Partial<AgentStatus>) => {
    set(state => {
      const current = state.statuses[agentId];
      const nextStatus: AgentStatus = current
        ? { ...current, ...updates }
        : {
            isOnline: false,
            lastHeartbeat: null,
            remoteMcpEnabled: false,
            remotePublicChatEnabled: false,
            remotePublicChatDomain: null,
            remotePublicChatUrl: null,
            tunnelUrl: null,
            isActive: false,
            tunnelStatus: null,
            ...updates,
          };

      return {
        statuses: {
          ...state.statuses,
          [agentId]: nextStatus,
        },
        lastUpdate: Date.now(),
      };
    });
  },

  // Refresh single agent status
  refreshAgent: async (agentId: string) => {
    try {
      const status = await typedApi.get('/agents/{agentId}/status', { params: { agentId } });

      set(state => ({
        statuses: {
          ...state.statuses,
          [agentId]: normalizeAgentStatus(status),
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
      // Use batch endpoint instead of N individual API calls for better performance
      // This reduces load time from ~2s to ~200ms for 15 agents
      const allStatuses = await typedApi.get('/agents/statuses');

      // Filter to only the agentIds we care about
      const statusMap: Record<string, AgentStatus> = {};
      agentIds.forEach(agentId => {
        if (allStatuses[agentId]) {
          statusMap[agentId] = normalizeAgentStatus(allStatuses[agentId]);
        }
      });

      set(state => ({
        statuses: {
          ...state.statuses,
          ...statusMap,
        },
        lastUpdate: Date.now(),
      }));
    } catch (error) {
      console.warn(
        '❌ [AgentStatusStore] Failed to refresh agent statuses (batch), falling back to individual calls:',
        error
      );

      // Fallback to individual calls if batch endpoint fails
      try {
        const statusPromises = agentIds.map(async agentId => {
          const status = await typedApi.get('/agents/{agentId}/status', { params: { agentId } });
          return { agentId, status };
        });

        const results = await Promise.all(statusPromises);
        const statusMap: Record<string, AgentStatus> = {};
        results.forEach(({ agentId, status }) => {
          statusMap[agentId] = normalizeAgentStatus(status);
        });

        set(state => ({
          statuses: {
            ...state.statuses,
            ...statusMap,
          },
          lastUpdate: Date.now(),
        }));
      } catch (fallbackError) {
        console.warn(
          '❌ [AgentStatusStore] Failed to refresh agent statuses (fallback):',
          fallbackError
        );
      }
    }
  },
}));
