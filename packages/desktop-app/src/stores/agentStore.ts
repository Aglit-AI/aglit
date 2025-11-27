import {
  AgentAsset,
  AgentConfig,
  AgentExamplePhrase,
  AgentSecurityConfig,
  AgentToolContext,
  ToolName,
} from '@aglit-ai/types';
import { create } from 'zustand';

import api from '../hooks/api';
import { ensureAgentName } from '../utils/agentName';
import { normalizeExamplePhraseList } from '../utils/examplePhraseUtils';

// Default contexts for each tool
const DEFAULT_TOOL_CONTEXTS: Partial<Record<ToolName, string>> = {
  // Google Workspace tools
  google_calendar_list: 'Schedule meetings and manage calendar events',
  google_drive_list: 'Organize and locate important documents',
  google_gmail_list: 'Help with professional email management and reading',
  google_gmail_send: 'Send professional emails and manage communication',
  google_find_contact: 'Find and manage contacts in Google Workspace',
};

// Helper function to get tool context with fallback to default
const getToolContext = (
  toolName: ToolName,
  agentContexts?: Partial<Record<ToolName, AgentToolContext>>
): string => {
  return (
    agentContexts?.[toolName]?.customDescription ||
    DEFAULT_TOOL_CONTEXTS[toolName] ||
    `Use the ${toolName} tool`
  );
};

type AgentScope = 'local' | 'personal' | 'team' | 'organization';

interface ApiKey {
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

  disabled?: boolean;

  examplePhrases?: AgentExamplePhrase[];
  assets?: AgentAsset[];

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
  upsertAgentFromConfig: (agent: AgentConfig) => void;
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
  setAgentRemoteAccess: (
    id: string,
    enabled: boolean,
    domain?: string,
    publicKey?: string,
    publicUrl?: string | null
  ) => void;
  setAgentAssets: (id: string, assets: AgentAsset[]) => void;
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
const normalizeExamplePhrases = (
  phrases: Array<string | AgentExamplePhrase> | undefined | null
): AgentExamplePhrase[] => {
  return normalizeExamplePhraseList(
    (phrases as Array<string | AgentExamplePhrase | null | undefined> | null) ?? null
  ).map(example =>
    example.tags && example.tags.length > 0
      ? { phrase: example.phrase, tags: [...example.tags] }
      : { phrase: example.phrase }
  );
};

const normalizeAgentAssets = (assets: AgentAsset[] | undefined | null): AgentAsset[] => {
  if (!Array.isArray(assets)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: AgentAsset[] = [];

  for (const entry of assets) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }

    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const label = typeof entry.label === 'string' ? entry.label.trim() : '';
    const uri = typeof entry.uri === 'string' ? entry.uri.trim() : '';
    const type = entry.type === 'url' ? 'url' : entry.type === 'file' ? 'file' : null;

    if (!id || !label || !uri || !type) {
      continue;
    }

    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    const description =
      typeof entry.description === 'string' ? entry.description.trim() : undefined;

    normalized.push({
      id,
      label,
      type,
      uri,
      ...(description ? { description } : {}),
    });
  }

  return normalized;
};

const isRemoteChatEnv = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  if ((window as any).__PUBLIC_CHAT_MODE__ === true) {
    return true;
  }
  const pathname = window.location?.pathname ?? '';
  const host = window.location?.host ?? '';
  return (
    /public-chats|remote-access\/user\/(chat|chats)|remote-access\/public/i.test(pathname) ||
    /trycloudflare\.com/i.test(host) ||
    (window.location?.search || '').includes('remoteAccessToken')
  );
};

// Load agents from backend unified API with fallback
const loadAgentsFromBackend = async (): Promise<Agent[]> => {
  // Skip loading in remote chat mode - agent config is injected
  if (isRemoteChatEnv()) {
    console.log('[AgentStore] Remote chat mode detected, skipping agent list load');
    return [];
  }

  try {
    const data = await api.call({ method: 'GET', path: '/agents' });
    const agents: Agent[] = (data.agents || []).map((agent: AgentConfig) =>
      mapAgentConfigToAgent(agent)
    );
    // Deduplicate by id to avoid duplicates after migrations
    const seen = new Set<string>();
    const unique = agents.filter(a => (seen.has(a.id) ? false : (seen.add(a.id), true)));
    return unique;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn('Backend not available, using default agent configuration:', message);
    return [];
  }
};

const initializeAgents = (() => {
  let initialized = false;
  return (set: (updater: (state: AgentState) => Partial<AgentState>) => void) => {
    if (initialized) {
      return;
    }
    // In remote chat we skip agent loading entirely
    if (isRemoteChatEnv()) {
      initialized = true;
      return;
    }
    initialized = true;

    // Defer loading agents to not block store initialization
    setTimeout(() => {
      void loadAgentsFromBackend()
        .then(backendAgents => {
          if (backendAgents.length === 0) {
            return;
          }

          const seen = new Set<string>();
          const uniqueAgents = backendAgents.filter(agent =>
            seen.has(agent.id) ? false : (seen.add(agent.id), true)
          );

          set(state => {
            // Only preserve current selection if it still exists, don't auto-select first agent
            const currentId =
              state.currentAgentId && uniqueAgents.some(agent => agent.id === state.currentAgentId)
                ? state.currentAgentId
                : null;
            return {
              agents: uniqueAgents,
              currentAgentId: currentId,
            };
          });
        })
        .catch(error => {
          console.warn('[AgentStore] Failed to load initial agents:', error);
        });
    }, 0);
  };
})();

const normalizeToolIds = (toolIds?: string[] | null): ToolName[] => {
  if (!Array.isArray(toolIds)) {
    return [];
  }
  return toolIds.map(id => id as ToolName);
};

const mapAgentConfigToAgent = (agent: AgentConfig): Agent => {
  return {
    ...agent,
    toolIds: normalizeToolIds(agent.toolIds as string[] | undefined),
    toolIdToAgentSpecificToolContext: (agent.toolIdToAgentSpecificToolContext || {}) as Partial<
      Record<ToolName, AgentToolContext>
    >,
    examplePhrases: normalizeExamplePhrases(agent.examplePhrases),
    assets: normalizeAgentAssets(agent.assets),
  };
};

export const useAgentStore = create<AgentState>((set, get) => ({
  agents: [], // Will be loaded from backend REST API
  currentAgentId: null, // Will be set after loading agents
  upsertAgentFromConfig: (agentConfig: AgentConfig) => {
    set(state => {
      const updatedAgent = mapAgentConfigToAgent(agentConfig);
      const existingIndex = state.agents.findIndex(agent => agent.id === updatedAgent.id);
      if (existingIndex >= 0) {
        const nextAgents = [...state.agents];
        nextAgents[existingIndex] = {
          ...nextAgents[existingIndex],
          ...updatedAgent,
        };
        return { agents: nextAgents };
      }

      return {
        agents: [updatedAgent, ...state.agents],
      };
    });
  },
  createAgent: (name?: string, scope: AgentScope = 'local') => {
    const id =
      typeof crypto !== 'undefined' && (crypto as any).randomUUID
        ? (crypto as any).randomUUID()
        : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const agentName = ensureAgentName(name);
    const agent: Agent = {
      id,
      name: agentName,
      toolIds: [],
      toolIdToAgentSpecificToolContext: {},
      examplePhrases: [],
      assets: [],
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
      params: { agentId: id },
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
    set(state => ({
      agents: state.agents.map(a => (a.id === id ? { ...a, startDirectory } : a)),
    }));
  },
  setAgentSecurityConfig: (id: string, securityConfig: AgentSecurityConfig) => {
    set(state => ({
      agents: state.agents.map(a => (a.id === id ? { ...a, securityConfig } : a)),
    }));
  },
  setAgentRemoteAccess: (
    id: string,
    enabled: boolean,
    domain?: string,
    publicKey?: string,
    publicUrl?: string | null
  ) => {
    set(state => ({
      agents: state.agents.map(a =>
        a.id === id
          ? {
              ...a,
              remoteAccessEnabled: enabled,
              remotePublicChatDomain: enabled ? domain : undefined,
              remotePublicChatUrl: enabled ? (publicUrl ?? null) : null,
              remoteAccessPublicKey: enabled ? publicKey : undefined,
            }
          : a
      ),
    }));
  },
  setAgentAssets: (id: string, assets: AgentAsset[]) => {
    const normalized = normalizeAgentAssets(assets);
    set(state => ({
      agents: state.agents.map(a => (a.id === id ? { ...a, assets: normalized } : a)),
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
    if (isRemoteChatEnv()) {
      return;
    }
    const backendAgents = await loadAgentsFromBackend();
    if (backendAgents.length > 0) {
      // Replace with backend list and ensure uniqueness by id
      const seen = new Set<string>();
      const uniqueAgents = backendAgents.filter(a =>
        seen.has(a.id) ? false : (seen.add(a.id), true)
      );
      set(state => {
        const currentId =
          state.currentAgentId && uniqueAgents.some(agent => agent.id === state.currentAgentId)
            ? state.currentAgentId
            : (uniqueAgents[0]?.id ?? null);
        return { agents: uniqueAgents, currentAgentId: currentId };
      });
    }
  },
}));

initializeAgents(updater => useAgentStore.setState(updater));
