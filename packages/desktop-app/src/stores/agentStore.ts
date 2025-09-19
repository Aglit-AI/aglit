import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { AgentConfigHelpers, AgentSecurityConfig, AgentToolContext, ToolName } from '../../shared/types/agent-types';
import { getApiUrl } from '../config/api';
import api from '../services/api';
import { RemoteAccessService } from '../services/remoteAccessService';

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
  agentContexts?: Partial<Record<ToolName, AgentToolContext>>
): string => {
  return (
    agentContexts?.[toolName]?.customDescription ||
    DEFAULT_TOOL_CONTEXTS[toolName] ||
    `Use the ${toolName} tool`
  );
};

export type AgentScope = 'local' | 'personal' | 'team' | 'organization';

export interface Agent {
  id: string;
  name: string;
  description?: string;
  successCriteria?: string;
  failureCriteria?: string;
  toolIds: ToolName[];
  agentSpecificToolContext: Partial<Record<ToolName, AgentToolContext>>;
  securityConfig?: AgentSecurityConfig; // Security configuration
  systemPrompt?: string;
  model?: string; // Add model configuration for the agent
  scope?: AgentScope; // Agent scope for organization (defaults to 'personal')
  picture?: string; // URL or path to agent profile picture
  categories?: string[]; // Array of category tags for the agent
  isDefault?: boolean; // Whether this is a default/system agent
  tags?: string[]; // General purpose tags for the agent
  remoteAccessEnabled?: boolean; // Whether remote access is enabled for this agent
  remoteAccessDomain?: string; // The public domain for remote access
  remoteAccessPublicKey?: string; // The RSA public key for this agent's remote access
}

interface AgentState {
  agents: Agent[];
  currentAgentId: string | null;
  createAgent: (name?: string, scope?: AgentScope) => Agent;
  deleteAgent: (id: string) => Promise<void>;
  renameAgent: (id: string, name: string) => void;
  setCurrentAgent: (id: string | null) => void;
  setAgentTools: (id: string, toolIds: ToolName[]) => void;
  setAgentToolContext: (id: string, toolId: ToolName, context: Partial<AgentToolContext>) => void;
  setAgentSystemPrompt: (id: string, systemPrompt: string) => void;
  setAgentDescription: (id: string, description: string) => void;
  setAgentSuccessCriteria: (id: string, successCriteria: string) => void;
  setAgentFailureCriteria: (id: string, failureCriteria: string) => void;
  setAgentModel: (id: string, model: string) => void;
  setAgentScope: (id: string, scope: AgentScope) => void;
  setAgentPicture: (id: string, picture: string) => void;
  setAgentCategories: (id: string, categories: string[]) => void;
  setAgentSecurityConfig: (id: string, securityConfig: AgentSecurityConfig) => void;
  setAgentRemoteAccess: (id: string, enabled: boolean, domain?: string, publicKey?: string) => void;
  refreshAgents: () => Promise<void>;
  // Filter methods
  getAgentsByScope: (scope: AgentScope) => Agent[];
  getLocalAgents: () => Agent[];
  getPersonalAgents: () => Agent[];
  getTeamAgents: () => Agent[];
  getOrganizationAgents: () => Agent[];
}

// Get default agent configuration by ID - fallback for offline mode
const getDefaultAgentById = async (agentId: string = 'executive-assistant-default'): Promise<Agent | null> => {
  try {
    // Try to get from backend first
    const response = await fetch(getApiUrl(`/agents/${agentId}`));
    if (response.ok) {
      const data = await response.json();
      return data.agent;
    }
  } catch (error) {
    console.warn('Backend not available, falling back to hardcoded default agent');
  }

  // Hardcoded fallback for offline mode - Executive Assistant only
  if (agentId === 'executive-assistant-default') {
    return {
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
      isDefault: true,
      tags: ['default'],
      agentSpecificToolContext: {
        google_calendar_list: {
          autoExecute: true,
          customDescription: 'Schedule meetings and manage calendar events',
        },
        google_drive_list: {
          autoExecute: true,
          customDescription: 'Organize and locate important documents',
        },
        google_drive_read_file: {
          autoExecute: true,
          customDescription: 'Read and analyze important documents',
        },
        google_drive_write_file: {
          autoExecute: false,
          customDescription: 'Create and edit documents in Google Drive',
        },
        google_gmail_list: {
          autoExecute: true,
          customDescription: 'Help with professional email management and reading',
        },
        google_find_contact: {
          autoExecute: true,
          customDescription: 'Find and manage contacts in Google Workspace',
        },
        google_gmail_send: {
          autoExecute: false,
          customDescription: 'Send professional emails and manage communication',
        },
        cite_document: {
          autoExecute: true,
          customDescription: 'Reference and cite documents in responses',
        },
        delegate: {
          autoExecute: true,
          customDescription: 'Delegate tasks to specialized agents',
        },
      },
      scope: 'local',
    };
  }

  return null;
};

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
    const defaultAgent = await getDefaultAgentById('executive-assistant-default');
    return defaultAgent ? [defaultAgent] : [];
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
          agentSpecificToolContext: {},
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
      setAgentToolContext: (id: string, toolId: ToolName, context: Partial<AgentToolContext>) => {
        set(state => ({
          agents: state.agents.map(a =>
            a.id === id
              ? {
                  ...a,
                  agentSpecificToolContext: {
                    ...a.agentSpecificToolContext,
                    [toolId]: {
                      ...a.agentSpecificToolContext[toolId],
                      ...context,
                    },
                  },
                }
              : a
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
      setAgentPicture: (id: string, picture: string) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, picture } : a)) }));
      },
      setAgentCategories: (id: string, categories: string[]) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, categories } : a)) }));
      },
      setAgentSecurityConfig: (id: string, securityConfig: AgentSecurityConfig) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, securityConfig } : a)) }));
      },
      setAgentRemoteAccess: (id: string, enabled: boolean, domain?: string, publicKey?: string) => {
        set(state => ({
          agents: state.agents.map(a =>
            a.id === id
              ? {
                  ...a,
                  remoteAccessEnabled: enabled,
                  remoteAccessDomain: enabled ? domain : undefined,
                  remoteAccessPublicKey: enabled ? publicKey : undefined,
                }
              : a
          ),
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
      refreshAgents: async () => {
        const backendAgents = await loadAgentsFromBackend();
        if (backendAgents.length > 0) {
          // Replace with backend list and ensure uniqueness by id
          const seen = new Set<string>();
          const uniqueAgents = backendAgents.filter(a =>
            seen.has(a.id) ? false : (seen.add(a.id), true)
          );
          set({ agents: uniqueAgents });
        }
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

          // Attempt to reconnect agents with remote access enabled
          try {
            const reconnectionResult = await RemoteAccessService.reconnectAllAgents(state.agents);

            if (reconnectionResult.reconnected.length > 0) {
              console.log(`🔄 [AgentStore] Successfully reconnected ${reconnectionResult.reconnected.length} agents`);
            }

            if (reconnectionResult.failed.length > 0) {
              console.warn(`⚠️ [AgentStore] Failed to reconnect ${reconnectionResult.failed.length} agents:`,
                reconnectionResult.failed.map(f => `${f.agent.name}: ${f.error}`).join(', '));
            }
          } catch (error) {
            console.error('❌ [AgentStore] Error during agent reconnection:', error);
          }
        }
      },
    }
  )
);
