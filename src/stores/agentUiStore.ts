import { create } from 'zustand';

export type AgentQuickAction = 'enableLocally' | 'enableRemotely';

interface AgentUiState {
  pendingAction: {
    agentId: string;
    action: AgentQuickAction;
  } | null;
  setPendingAction: (agentId: string, action: AgentQuickAction) => void;
  clearPendingAction: () => void;
}

export const useAgentUiStore = create<AgentUiState>(set => ({
  pendingAction: null,
  setPendingAction: (agentId, action) => set({ pendingAction: { agentId, action } }),
  clearPendingAction: () => set({ pendingAction: null }),
}));
