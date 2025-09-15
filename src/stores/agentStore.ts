import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { ToolName } from '../../shared/types/agent-types';
import { getApiUrl } from '../config/api';
import api from '../services/api';

// Default contexts for each tool
export const DEFAULT_TOOL_CONTEXTS: Partial<Record<ToolName, string>> = {
  // Google Workspace tools
  google_calendar_list: 'Schedule meetings and manage calendar events',
  google_drive_list: 'Organize and locate important documents',
  google_gmail_list: 'Help with professional email management and reading',
  google_gmail_send: 'Send professional emails and manage communication',
  google_find_contact: 'Find and manage contacts in Google Workspace',
};

// Helper function to get tool context with fallback to default
export const getToolContext = (
  toolName: ToolName,
  agentContexts?: Partial<Record<string, string>>
): string => {
  return agentContexts?.[toolName] || DEFAULT_TOOL_CONTEXTS[toolName] || `Use the ${toolName} tool`;
};

export type AgentScope = 'local' | 'personal' | 'team' | 'organization';

export interface Agent {
  id: string;
  name: string;
  description?: string;
  successCriteria?: string;
  failureCriteria?: string;
  toolIds: ToolName[];
  contextsByTool?: Partial<Record<ToolName, string>>;
  systemPrompt?: string;
  model?: string; // Add model configuration for the agent
  autoExecuteTools?: Partial<Record<ToolName, boolean>>; // Track which tools can be auto-executed
  scope?: AgentScope; // Agent scope for organization (defaults to 'personal')
}

interface AgentState {
  agents: Agent[];
  currentAgentId: string | null;
  createAgent: (name?: string, scope?: AgentScope) => Agent;
  deleteAgent: (id: string) => Promise<void>;
  renameAgent: (id: string, name: string) => void;
  setCurrentAgent: (id: string | null) => void;
  setAgentTools: (id: string, toolIds: ToolName[]) => void;
  setAgentContexts: (id: string, contexts: Partial<Record<ToolName, string>>) => void;
  setAgentSystemPrompt: (id: string, systemPrompt: string) => void;
  setAgentDescription: (id: string, description: string) => void;
  setAgentSuccessCriteria: (id: string, successCriteria: string) => void;
  setAgentFailureCriteria: (id: string, failureCriteria: string) => void;
  setAgentModel: (id: string, model: string) => void;
  setAgentScope: (id: string, scope: AgentScope) => void;
  setAgentAutoExecuteTools: (
    id: string,
    autoExecuteTools: Partial<Record<ToolName, boolean>>
  ) => void;
  // Filter methods
  getAgentsByScope: (scope: AgentScope) => Agent[];
  getLocalAgents: () => Agent[];
  getPersonalAgents: () => Agent[];
  getTeamAgents: () => Agent[];
  getOrganizationAgents: () => Agent[];
}

// Default agent configuration for browser/fallback mode
const getDefaultAgentConfig = (): Agent => ({
  id: 'executive-assistant-default',
  name: 'Executive Assistant (Google)',
  description:
    'A professional assistant that helps manage your email, calendar, contacts, and documents with Google Workspace integration.',
  toolIds: [
    'google_calendar_list',
    'google_drive_list',
    'google_drive_read_file',
    'google_drive_write_file',
    'google_gmail_list',
    'google_gmail_send',
    'google_find_contact',
    'cite_document',
    'delegate',
  ],
  systemPrompt:
    'You are a professional executive assistant with Google Workspace access. Help users efficiently manage email, calendar, contacts, and documents. You write professional summaries and emails.',
  model: 'qwen3:4b-instruct',
  contextsByTool: {},
  autoExecuteTools: {
    google_calendar_list: true,
    google_drive_list: true,
    google_drive_read_file: true,
    google_drive_write_file: false,
    google_gmail_list: true,
    google_find_contact: true,
    google_gmail_send: false,
    cite_document: true,
    delegate: true,
  },
  scope: 'local',
});

// Load agents from backend REST API with fallback
const loadAgentsFromBackend = async (): Promise<Agent[]> => {
  try {
    const response = await fetch(getApiUrl('/agents'));
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    const data = await response.json();
    const agents: Agent[] = data.agents || [];
    // Deduplicate by id to avoid duplicates after migrations
    const seen = new Set<string>();
    const unique = agents.filter(a => (seen.has(a.id) ? false : (seen.add(a.id), true)));
    return unique;
  } catch (error) {
    console.warn('Backend not available, using default agent configuration:', error.message);
    return [getDefaultAgentConfig()];
  }
};

export const useAgentStore = create<AgentState>()(
  persist(
    (set, get) => ({
      agents: [], // Will be loaded from backend REST API
      currentAgentId: null, // Will be set after loading agents
      createAgent: (name?: string, scope: AgentScope = 'local') => {
        const id =
          typeof crypto !== 'undefined' && (crypto as any).randomUUID
            ? (crypto as any).randomUUID()
            : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const agent: Agent = {
          id,
          name: name || 'New Agent',
          toolIds: [],
          contextsByTool: {} as Partial<Record<ToolName, string>>,
          autoExecuteTools: {} as Partial<Record<ToolName, boolean>>,
          scope,
        };
        set(state => ({ agents: [agent, ...state.agents], currentAgentId: id }));
        return agent;
      },
      deleteAgent: async (id: string) => {
        // Persist deletion to backend (IPC or REST depending on environment)
        await api.deleteAgent(id);

        // If backend deletion succeeded, update local state
        set(state => ({
          agents: state.agents.filter(a => a.id !== id),
          currentAgentId: state.currentAgentId === id ? null : state.currentAgentId,
        }));
      },
      renameAgent: (id: string, name: string) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, name } : a)) }));
      },
      setCurrentAgent: (id: string | null) => set({ currentAgentId: id }),
      setAgentTools: (id: string, toolIds: ToolName[]) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, toolIds } : a)) }));
      },
      setAgentContexts: (id: string, contexts: Partial<Record<ToolName, string>>) => {
        set(state => ({
          agents: state.agents.map(a =>
            a.id === id ? { ...a, contextsByTool: { ...(a.contextsByTool || {}), ...contexts } } : a
          ),
        }));
      },
      setAgentSystemPrompt: (id: string, systemPrompt: string) => {
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, systemPrompt } : a)),
        }));
      },
      setAgentDescription: (id: string, description: string) => {
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, description } : a)),
        }));
      },
      setAgentSuccessCriteria: (id: string, successCriteria: string) => {
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, successCriteria } : a)),
        }));
      },
      setAgentFailureCriteria: (id: string, failureCriteria: string) => {
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, failureCriteria } : a)),
        }));
      },
      setAgentModel: (id: string, model: string) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, model } : a)) }));
      },
      setAgentScope: (id: string, scope: AgentScope) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, scope } : a)) }));
      },
      setAgentAutoExecuteTools: (
        id: string,
        autoExecuteTools: Partial<Record<ToolName, boolean>>
      ) => {
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, autoExecuteTools } : a)),
        }));
      },
      // Filter methods
      getAgentsByScope: (scope: AgentScope) => {
        return get().agents.filter(agent => (agent.scope || 'local') === scope);
      },
      getLocalAgents: () => {
        return get().agents.filter(agent => (agent.scope || 'local') === 'local');
      },
      getPersonalAgents: () => {
        return get().agents.filter(agent => agent.scope === 'personal');
      },
      getTeamAgents: () => {
        return get().agents.filter(agent => agent.scope === 'team');
      },
      getOrganizationAgents: () => {
        return get().agents.filter(agent => agent.scope === 'organization');
      },
    }),
    {
      name: 'agents-store',
      onRehydrateStorage: () => async state => {
        if (state) {
          // Load agents from backend
          const backendAgents = await loadAgentsFromBackend();
          if (backendAgents.length > 0) {
            // Replace with backend list and ensure uniqueness by id
            const seen = new Set<string>();
            state.agents = backendAgents.filter(a =>
              seen.has(a.id) ? false : (seen.add(a.id), true)
            );
            // Set current agent to first agent if none selected
            if (!state.currentAgentId || !state.agents.find(a => a.id === state.currentAgentId)) {
              state.currentAgentId = backendAgents[0].id;
            }
          }
        }
      },
    }
  )
);
