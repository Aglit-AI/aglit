import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { AgentConfig, AgentExamplePhrase, AgentSecurityConfig, AgentToolContext, ToolName } from '@aglit-ai/types';
import api from '../hooks/api';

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

export interface ApiKey {
  id: string;
  name: string;
  key: string;
  createdAt: string;
  lastUsed?: string;
}

// Extend AgentConfig from shared types and add UI-specific fields
export interface Agent extends Omit<AgentConfig, 'toolIds' | 'toolIdToAgentSpecificToolContext'> {
  // Override toolIds to use ToolName union type for frontend
  toolIds: ToolName[];
  toolIdToAgentSpecificToolContext: Partial<Record<ToolName, AgentToolContext>>;

  examplePhrases?: AgentExamplePhrase[];

  // UI-specific fields not in AgentConfig
  description?: string;
  successCriteria?: string;
  failureCriteria?: string;
  scope?: AgentScope;
  tags?: string[];
  apiKeys?: ApiKey[];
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
  setAgentShortDescription: (id: string, shortDescription: string) => void;
  setAgentSuccessCriteria: (id: string, successCriteria: string) => void;
  setAgentFailureCriteria: (id: string, failureCriteria: string) => void;
  setAgentScope: (id: string, scope: AgentScope) => void;
  setAgentPicture: (id: string, picture: string) => void;
  setAgentCategories: (id: string, categories: string[]) => void;
  setAgentExamplePhrases: (id: string, examplePhrases: AgentExamplePhrase[]) => void;
  setAgentStartDirectory: (id: string, startDirectory?: string) => void;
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
// Executive Assistant UUID: d0a6b7c8-5f48-6db1-ce4f-1a7b8c9d0e1f
const toExamplePhrase = (input: string | AgentExamplePhrase): AgentExamplePhrase => {
  if (typeof input === 'string') {
    const phrase = input.trim();
    return phrase ? { phrase } : { phrase: input };
  }

  const phrase = (input?.phrase || '').trim();
  return {
    phrase,
    ...(input?.safeForAutoLaunch !== undefined ? { safeForAutoLaunch: input.safeForAutoLaunch } : {}),
  };
};

const normalizeExamplePhrases = (phrases: Array<string | AgentExamplePhrase> | undefined | null): AgentExamplePhrase[] => {
  if (!Array.isArray(phrases)) {
    return [];
  }

  return phrases
    .map(toExamplePhrase)
    .filter(item => Boolean(item.phrase));
};

const getDefaultAgentById = async (agentId: string = 'd0a6b7c8-5f48-6db1-ce4f-1a7b8c9d0e1f'): Promise<Agent | null> => {
  try {
    // Try to get from backend first
    const data = await api.call({ method: 'GET', path: `/agents/${agentId}` });
    return data.agent;
  } catch (error) {
    console.warn('Backend not available, falling back to hardcoded default agent');
  }

  // Hardcoded fallback for offline mode - Executive Assistant only
  if (agentId === 'd0a6b7c8-5f48-6db1-ce4f-1a7b8c9d0e1f') {
    return {
      id: 'd0a6b7c8-5f48-6db1-ce4f-1a7b8c9d0e1f',
      name: 'Executive Assistant (Google)',
      description:
        'A ready-to-use executive assistant configured with Google Workspace tools for email, calendar, contacts, and document workflows.',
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
      isDefault: true,
      tags: ['default'],
      toolIdToAgentSpecificToolContext: {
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
          delegateTargets: [
            {
              id: 'tool-builder',
              name: 'Tool Builder',
            },
          ],
          toolMetadata: {
            id: 'delegate',
            name: 'delegate',
            description: 'Delegate to the Tool Builder agent for focused tool-creation workflows.',
            providerId: 'system',
            category: 'Delegation',
            inputSchema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                targetAgentId: {
                  type: 'string',
                  enum: ['tool-builder'],
                  default: 'tool-builder',
                  description: 'ID of the agent that will execute the delegated request.',
                  'x-type': 'id',
                },
                targetAgentName: {
                  type: 'string',
                  enum: ['Tool Builder'],
                  default: 'Tool Builder',
                  description: 'Friendly name for the delegated agent.',
                },
                request: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 4000,
                  description: 'Detailed instructions for the Tool Builder agent to execute.',
                },
                parentChatId: {
                  type: 'string',
                  minLength: 1,
                  description: 'ID of the chat initiating the delegation.',
                  'x-type': 'id',
                },
                userId: {
                  type: 'string',
                  description: 'User context for delegation.',
                  'x-type': 'id',
                },
                reconnect: {
                  type: 'boolean',
                  description: 'Set to true when polling an existing delegated chat.',
                  default: false,
                },
                delegatedChatId: {
                  type: 'string',
                  minLength: 1,
                  description: 'Existing delegated chat ID to reconnect to.',
                  'x-type': 'id',
                },
              },
              required: ['targetAgentId', 'targetAgentName', 'parentChatId', 'request'],
              allOf: [
                {
                  if: {
                    properties: { reconnect: { const: true } },
                    required: ['reconnect'],
                  },
                  then: {
                    required: ['delegatedChatId'],
                  },
                },
                {
                  if: {
                    properties: { delegatedChatId: { type: 'string' } },
                    required: ['delegatedChatId'],
                  },
                  then: {
                    required: ['reconnect'],
                  },
                },
              ],
            },
            outputSchema: {
              type: 'object',
              properties: {
                delegatedChatId: {
                  type: 'string',
                  description: 'Identifier of the delegated chat that was created or inspected.',
                  'x-type': 'id',
                },
                parentChatId: {
                  type: 'string',
                  description: 'The parent chat for the delegation.',
                  'x-type': 'id',
                },
                reconnectHint: {
                  type: 'boolean',
                  description: 'Indicates if the tool recommends reconnect usage.',
                },
                sleepSeconds: {
                  type: 'number',
                  description: 'Suggested delay before the next status check.',
                },
                isComplete: {
                  type: 'boolean',
                  description: 'Whether the delegated chat reports completion.',
                },
                messageCount: {
                  type: 'number',
                  description: 'Current message count in the delegated chat.',
                },
              },
            },
          },
        },
      },
      examplePhrases: [
        { phrase: 'Summarize my unread emails', safeForAutoLaunch: true },
        { phrase: 'Schedule a meeting for next Tuesday' },
        { phrase: 'Find documents about Q4 planning' },
      ],
      scope: 'local',
    };
  }

  return null;
};

// Load agents from backend unified API with fallback
const loadAgentsFromBackend = async (): Promise<Agent[]> => {
  try {
    const data = await api.call({ method: 'GET', path: '/agents' });
    const agents: Agent[] = (data.agents || []).map((agent: Agent) => ({
      ...agent,
      examplePhrases: normalizeExamplePhrases(agent.examplePhrases),
    }));
    // Deduplicate by id to avoid duplicates after migrations
    const seen = new Set<string>();
    const unique = agents.filter(a => (seen.has(a.id) ? false : (seen.add(a.id), true)));
    return unique;
  } catch (error) {
    console.warn('Backend not available, using default agent configuration:', error.message);
    const defaultAgent = await getDefaultAgentById('d0a6b7c8-5f48-6db1-ce4f-1a7b8c9d0e1f'); // Executive Assistant UUID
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
          toolIdToAgentSpecificToolContext: {},
          examplePhrases: [],
          scope,
        };
        set(state => ({ agents: [agent, ...state.agents], currentAgentId: id }));
        return agent;
      },
      deleteAgent: async (id: string) => {
        // Persist deletion to backend (IPC or REST depending on environment)
        await api.call({
          method: 'DELETE',
          path: '/agents/:agentId',
          params: { agentId: id }
        });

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
                  toolIdToAgentSpecificToolContext: {
                    ...a.toolIdToAgentSpecificToolContext,
                    [toolId]: {
                      ...a.toolIdToAgentSpecificToolContext[toolId],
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
      setAgentDescription: (id: string, systemPrompt: string) => {
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, systemPrompt } : a)),
        }));
      },
      setAgentShortDescription: (id: string, shortDescription: string) => {
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, shortDescription } : a)),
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
      setAgentScope: (id: string, scope: AgentScope) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, scope } : a)) }));
      },
      setAgentPicture: (id: string, picture: string) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, picture } : a)) }));
      },
      setAgentCategories: (id: string, categories: string[]) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, categories } : a)) }));
      },
      setAgentExamplePhrases: (id: string, examplePhrases: AgentExamplePhrase[]) => {
        const normalized = normalizeExamplePhrases(examplePhrases);
        set(state => ({
          agents: state.agents.map(a => (a.id === id ? { ...a, examplePhrases: normalized } : a)),
        }));
      },
      setAgentStartDirectory: (id: string, startDirectory?: string) => {
        set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, startDirectory } : a)) }));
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

          // Note: Removed auto-reconnection logic - agents should only be published when user explicitly requests it
        }
      },
    }
  )
);
