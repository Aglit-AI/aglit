import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface Agent {
  id: string;
  name: string;
  toolNames: string[];
  contextsByTool?: Record<string, string>;
}

interface AgentState {
  agents: Agent[];
  currentAgentId: string | null;
  createAgent: (name?: string) => Agent;
  deleteAgent: (id: string) => void;
  renameAgent: (id: string, name: string) => void;
  setCurrentAgent: (id: string | null) => void;
  setAgentTools: (id: string, toolNames: string[]) => void;
  setAgentContexts: (id: string, contexts: Record<string, string>) => void;
}

export const useAgentStore = create<AgentState>()(
  persist(
    (set, get) => ({
      agents: [],
      currentAgentId: null,
      createAgent: (name?: string) => {
        const id = (typeof crypto !== 'undefined' && (crypto as any).randomUUID) ? (crypto as any).randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const agent: Agent = { id, name: name || 'New Agent', toolNames: [], contextsByTool: {} };
        set(state => ({ agents: [agent, ...state.agents], currentAgentId: id }));
        return agent;
      },
      deleteAgent: (id: string) => {
        set(state => ({ agents: state.agents.filter(a => a.id !== id), currentAgentId: state.currentAgentId === id ? null : state.currentAgentId }));
      },
      renameAgent: (id: string, name: string) => {
        set(state => ({ agents: state.agents.map(a => a.id === id ? { ...a, name } : a) }));
      },
      setCurrentAgent: (id: string | null) => set({ currentAgentId: id }),
      setAgentTools: (id: string, toolNames: string[]) => {
        set(state => ({ agents: state.agents.map(a => a.id === id ? { ...a, toolNames } : a) }));
      },
      setAgentContexts: (id: string, contexts: Record<string, string>) => {
        set(state => ({ agents: state.agents.map(a => a.id === id ? { ...a, contextsByTool: { ...(a.contextsByTool || {}), ...contexts } } : a) }));
      }
    }),
    {
      name: 'agents-store'
    }
  )
);
