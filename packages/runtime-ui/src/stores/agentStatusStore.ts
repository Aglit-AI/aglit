import { isMobileNativeRuntimeView } from '../api/private-native-runtime';
import { create } from 'zustand';

import { executeTool } from '../hooks/useToolsAPI';

interface AgentStatus {
  isOnline: boolean;
  lastHeartbeat?: string;
  remoteMcpEnabled: boolean;
  remotePublicChatEnabled: boolean;
  remotePublicChatDomain?: string;
  remotePublicChatUrl?: string;
  tunnelUrl?: string;
  isActive: boolean;
  tunnelStatus?: string;
}

const normalizeAgentStatus = (status?: Partial<AgentStatus> | null): AgentStatus => ({
  isOnline: status?.isOnline ?? false,
  lastHeartbeat: status?.lastHeartbeat ?? undefined,
  remoteMcpEnabled: status?.remoteMcpEnabled ?? false,
  remotePublicChatEnabled: status?.remotePublicChatEnabled ?? false,
  remotePublicChatDomain: status?.remotePublicChatDomain ?? undefined,
  remotePublicChatUrl: status?.remotePublicChatUrl ?? undefined,
  tunnelUrl: status?.tunnelUrl ?? undefined,
  isActive: status?.isActive ?? false,
  tunnelStatus: status?.tunnelStatus ?? undefined,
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
            lastHeartbeat: undefined,
            remoteMcpEnabled: false,
            remotePublicChatEnabled: false,
            remotePublicChatDomain: undefined,
            remotePublicChatUrl: undefined,
            tunnelUrl: undefined,
            isActive: false,
            tunnelStatus: undefined,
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
    // Local mobile agents have no published desktop tunnel/status service.
    if (isMobileNativeRuntimeView()) return;
    try {
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'status', agentId },
        x_aglit_ai_tool_reason: `UI: Get agent status ${agentId}`,
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to load agent status');
      }

      const agentStatus = (result.data as any)?.agentStatus;
      set(state => ({
        statuses: {
          ...state.statuses,
          [agentId]: normalizeAgentStatus(agentStatus),
        },
        lastUpdate: Date.now(),
      }));
    } catch (error) {
      console.warn(`❌ [AgentStatusStore] Failed to refresh agent status for ${agentId}:`, error);
    }
  },

  // Refresh multiple agent statuses by calling individual endpoints
  refreshAllAgents: async (agentIds: string[]) => {
    if (agentIds.length === 0 || isMobileNativeRuntimeView()) return;

    try {
      // Use batch endpoint instead of N individual API calls for better performance
      // This reduces load time from ~2s to ~200ms for 15 agents
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'statuses' },
        x_aglit_ai_tool_reason: 'UI: Get agent statuses',
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to load agent statuses');
      }
      const allStatuses = (result.data as any)?.agentStatuses as
        | Record<string, AgentStatus>
        | undefined;

      // Filter to only the agentIds we care about
      const statusMap: Record<string, AgentStatus> = {};
      agentIds.forEach(agentId => {
        if (allStatuses?.[agentId]) {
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
          const result = await executeTool({
            toolName: 'p1_agent',
            args: { action: 'status', agentId },
            x_aglit_ai_tool_reason: `UI: Get agent status ${agentId}`,
          });
          if (!result.success || !result.data) {
            throw new Error(result.error || 'Failed to load agent status');
          }
          return { agentId, status: result.data.agentStatus };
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
