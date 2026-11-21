import { create } from 'zustand';

import type { RemoteHeaderDeviceOption } from '../components/aglit/RemoteDeviceSelector';

interface AgentConfigTarget {
  employeeId: string;
  agentName?: string | null;
  initialAgentConfig?: Record<string, unknown> | null;
  device?: RemoteHeaderDeviceOption | null;
  onDeleteEmployee?: () => void | Promise<void>;
}

interface AgentConfigState {
  isOpen: boolean;
  target: AgentConfigTarget | null;
  setTarget: (target: AgentConfigTarget | null) => void;
  openForTarget: (target: AgentConfigTarget) => void;
  open: () => void;
  close: () => void;
}

const normalizeTarget = (target: AgentConfigTarget | null): AgentConfigTarget | null => {
  const employeeId = target?.employeeId?.trim();
  if (!employeeId) {
    return null;
  }
  const agentName = target?.agentName?.trim() || null;
  return {
    employeeId,
    agentName,
    ...(target?.device ? { device: target.device } : {}),
    ...(target?.onDeleteEmployee ? { onDeleteEmployee: target.onDeleteEmployee } : {}),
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
  openForTarget: target =>
    set(() => {
      const normalizedTarget = normalizeTarget(target);
      return normalizedTarget
        ? { target: normalizedTarget, isOpen: true }
        : { target: null, isOpen: false };
    }),
  open: () => set(state => (state.target ? { isOpen: true } : state)),
  close: () => set({ isOpen: false }),
}));
