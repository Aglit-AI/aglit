import { create } from 'zustand';

interface AgentConfigTarget {
  agentId: string;
  agentName?: string | null;
  initialAgentConfig?: Record<string, unknown> | null;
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
  return {
    agentId,
    agentName,
    ...(target?.initialAgentConfig &&
    typeof target.initialAgentConfig === 'object' &&
    !Array.isArray(target.initialAgentConfig)
      ? { initialAgentConfig: target.initialAgentConfig }
      : {}),
  };
};

export const useAgentConfigStore = create<AgentConfigState>()(set => ({
  isOpen: false,
  target: null,
  setTarget: target => set({ target: normalizeTarget(target) }),
  open: () => set(state => (state.target ? { isOpen: true } : state)),
  close: () => set({ isOpen: false }),
}));
