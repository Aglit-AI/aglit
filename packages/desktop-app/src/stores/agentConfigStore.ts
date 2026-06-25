import { create } from 'zustand';

interface AgentConfigTarget {
  agentId: string;
  agentName?: string | null;
}

interface AgentConfigState {
  isOpen: boolean;
  target: AgentConfigTarget | null;
  setTarget: (target: AgentConfigTarget | null) => void;
  open: () => void;
  close: () => void;
}

const normalizeTarget = (target: AgentConfigTarget | null): AgentConfigTarget | null => {
  const agentId = target?.agentId?.trim();
  if (!agentId) {
    return null;
  }
  const agentName = target?.agentName?.trim() || null;
  return { agentId, agentName };
};

export const useAgentConfigStore = create<AgentConfigState>()(set => ({
  isOpen: false,
  target: null,
  setTarget: target => set({ target: normalizeTarget(target) }),
  open: () => set(state => (state.target ? { isOpen: true } : state)),
  close: () => set({ isOpen: false }),
}));
