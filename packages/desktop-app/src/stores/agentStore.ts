import {
  AgentAsset,
  AgentExamplePhrase,
  AgentScenario,
  AgentSecurityConfig,
  AgentToolContext,
  ProviderModelSettings,
  normalizeExamplePhraseList,
  type Provider,
} from '@aglit-ai/types';
import { create } from 'zustand';

import { executeTool } from '../hooks/useToolsAPI';
import { crossWindowSync } from './crossWindowSync';
import { ensureAgentName } from '../utils/agentName';
import type { ApiAgent, ApiKey } from '../types/api';

// Helper function to get tool context with fallback to default

type AgentScope = 'local' | 'personal' | 'team' | 'organization';

export type AvatarTraitSource = 'system' | 'custom';

export interface AvatarTraitItem {
  name: string;
  enabled?: boolean;
  source?: AvatarTraitSource;
}

// UI Agent type with proper types - standalone to avoid ApiAgent's index signature contamination
export interface Agent {
  // Required field
  id: string;
  // Optional string fields from API
  name?: string;
  description?: string;
  systemPrompt?: string;
  shortDescription?: string;
  picture?: string;
  startDirectory?: string;
  agentFramework?: string;
  code?: string;
  codeFilePath?: string;
  deletedAt?: string;
  createdAt?: string;
  updatedAt?: string;
  remotePublicChatDomain?: string;
  remotePublicChatUrl?: string | null;
  remoteAccessPublicKey?: string;
  // Optional array fields
  toolIds?: string[];
  capabilities?: string[];
  categories?: string[];
  tags?: string[];
  // Optional boolean fields
  hidden?: boolean;
  disabled?: boolean;
  isDefault?: boolean;
  remoteMcpEnabled?: boolean;
  remotePublicChatEnabled?: boolean;
  enablePublicChatByDefault?: boolean;
  memoryEnabled?: boolean;
  // Optional number fields
  toolTimeoutSeconds?: number | null;
  maxToolResponseSize?: number | null;
  maxThinkingChain?: number | null;
  // Provider from API
  provider?: Provider;
  // Complex fields with proper UI types
  toolIdToAgentSpecificToolContext?: Partial<Record<string, AgentToolContext>>;
  providerSettings?: ProviderModelSettings;
  securityConfig?: AgentSecurityConfig;
  examplePhrases?: AgentExamplePhrase[];
  scenarios?: AgentScenario[];
  introductionPhrases?: string[];
  fillerPhrases?: string[];
  greetingPhrases?: string[];
  wakeWords?: string[];
  assets?: AgentAsset[];
  avatarEmotions?: AvatarTraitItem[];
  avatarActions?: AvatarTraitItem[];
  importSource?: {
    agentId?: string;
    externalAgentId?: string;
    externalVersion?: number;
    importedAt?: string;
    sourceUrl?: string;
  };
  // UI-specific fields not in the API schema
  successCriteria?: string;
  failureCriteria?: string;
  scope?: AgentScope;
  apiKeys?: ApiKey[];
}

interface AgentState {
  agents: Agent[];
  currentAgentId: string | null;
  upsertAgentFromConfig: (agent: ApiAgent) => void;
  createAgent: (name?: string, scope?: AgentScope) => Agent;
  deleteAgent: (id: string) => Promise<void>;
  renameAgent: (id: string, name: string) => void;
  setCurrentAgent: (id: string | null) => void;
  setAgentTools: (id: string, toolIds: string[]) => void;
  setAgentToolContext: (id: string, toolId: string, context: Partial<AgentToolContext>) => void;
  setAgentSystemPrompt: (id: string, systemPrompt: string) => void;
  setAgentDescription: (id: string, description: string) => void;
  setAgentShortDescription: (id: string, shortDescription: string) => void;
  setAgentSuccessCriteria: (id: string, successCriteria: string) => void;
  setAgentFailureCriteria: (id: string, failureCriteria: string) => void;
  setAgentScope: (id: string, scope: AgentScope) => void;
  setAgentPicture: (id: string, picture: string) => void;
  setAgentCategories: (id: string, categories: string[]) => void;
  setAgentWakeWords: (id: string, wakeWords: string[]) => void;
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

const normalizeIntroductionPhrases = (phrases: unknown): string[] => {
  if (!Array.isArray(phrases)) {
    return [];
  }
  return phrases
    .map((entry: unknown) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter(Boolean);
};

const normalizeAvatarTraits = (traits: unknown): AvatarTraitItem[] => {
  if (!Array.isArray(traits)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: AvatarTraitItem[] = [];

  for (const entry of traits) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }

    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name) {
      continue;
    }

    const key = name.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    const enabled = typeof entry.enabled === 'boolean' ? entry.enabled : true;
    const source =
      entry.source === 'system' || entry.source === 'custom' ? entry.source : undefined;

    normalized.push({ name, enabled, source });
  }

  return normalized;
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

const normalizeAgentScenarios = (
  scenarios: AgentScenario[] | undefined | null
): AgentScenario[] => {
  if (!Array.isArray(scenarios)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: AgentScenario[] = [];

  for (const entry of scenarios) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }

    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!id || !name) {
      continue;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    const description =
      typeof entry.description === 'string' ? entry.description.trim() : undefined;
    const toolId =
      typeof (entry as any).toolId === 'string' ? (entry as any).toolId.trim() : undefined;
    const entryPoint =
      typeof (entry as any).entryPoint === 'string' && (entry as any).entryPoint.trim().length > 0
        ? (entry as any).entryPoint.trim()
        : undefined;
    const isVisibleInDropdown =
      typeof (entry as any).isVisibleInDropdown === 'boolean'
        ? (entry as any).isVisibleInDropdown
        : true;
    const variables =
      entry &&
      typeof (entry as any).variables === 'object' &&
      !Array.isArray((entry as any).variables)
        ? Object.fromEntries(
            Object.entries((entry as any).variables as Record<string, unknown>).map(
              ([key, value]) => [key, typeof value === 'string' ? value : String(value)]
            )
          )
        : undefined;

    normalized.push({
      id,
      name,
      ...(description ? { description } : {}),
      ...(toolId ? { toolId } : {}),
      ...(entryPoint ? { entryPoint } : {}),
      isVisibleInDropdown,
      ...(variables ? { variables } : {}),
    });
  }

  return normalized;
};

const isRemoteChatEnv = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const chatMode = (window as any).__CHAT_MODE__;
  if (chatMode === 'public' || chatMode === 'user') {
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
    return [];
  }

  try {
    const result = await executeTool({
      toolName: 'p1_agent',
      args: { action: 'list' },
      x_aglit_tool_reason: 'UI: Load agents',
    });
    if (!result.success || !result.data) {
      throw new Error(result.error || 'Failed to load agents');
    }
    const rawAgents = (result.data as any)?.agents ?? [];
    // Debug: Check root agent examplePhrases in raw response
    const rawRootAgent = (rawAgents as Array<{ id?: string; examplePhrases?: unknown[] }>).find(
      a => a.id === 'root-agent'
    );
    if (rawRootAgent) {
      console.log(
        '[AgentStore] Raw root agent examplePhrases count:',
        rawRootAgent.examplePhrases?.length ?? 0
      );
      const sample = rawRootAgent.examplePhrases?.slice(0, 2);
      console.log('[AgentStore] Sample phrases:', JSON.stringify(sample));
    }
    const agents: Agent[] = (rawAgents as Array<{ id?: string; [key: string]: unknown }>)
      .filter(
        (agent): agent is { id: string; [key: string]: unknown } =>
          typeof agent.id === 'string' && agent.id.length > 0
      )
      .map(agent => mapAgentConfigToAgent(agent as unknown as ApiAgent & { id: string }));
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

const normalizeToolIds = (toolIds?: string[] | null): string[] => {
  if (!Array.isArray(toolIds)) {
    return [];
  }
  return toolIds.filter(id => typeof id === 'string' && id.trim().length > 0);
};

const mapAgentConfigToAgent = (agent: ApiAgent): Agent => {
  // Explicitly map properties to avoid index signature contamination from ApiAgent
  return {
    // Required field
    id: agent.id as string,
    // Optional string fields
    name: agent.name as string | undefined,
    description: agent.description as string | undefined,
    systemPrompt: agent.systemPrompt as string | undefined,
    shortDescription: agent.shortDescription as string | undefined,
    picture: agent.picture as string | undefined,
    startDirectory: agent.startDirectory as string | undefined,
    agentFramework: agent.agentFramework as string | undefined,
    code: agent.code as string | undefined,
    codeFilePath: agent.codeFilePath as string | undefined,
    deletedAt: agent.deletedAt as string | undefined,
    createdAt: agent.createdAt as string | undefined,
    updatedAt: agent.updatedAt as string | undefined,
    remotePublicChatDomain: agent.remotePublicChatDomain as string | undefined,
    remotePublicChatUrl: agent.remotePublicChatUrl as string | null | undefined,
    remoteAccessPublicKey: agent.remoteAccessPublicKey as string | undefined,
    // Optional array fields
    toolIds: normalizeToolIds(agent.toolIds ?? []),
    capabilities: agent.capabilities as string[] | undefined,
    categories: agent.categories as string[] | undefined,
    tags: agent.tags as string[] | undefined,
    // Optional boolean fields
    hidden: agent.hidden as boolean | undefined,
    disabled: agent.disabled as boolean | undefined,
    isDefault: agent.isDefault as boolean | undefined,
    remoteMcpEnabled: agent.remoteMcpEnabled as boolean | undefined,
    remotePublicChatEnabled: agent.remotePublicChatEnabled as boolean | undefined,
    enablePublicChatByDefault: agent.enablePublicChatByDefault as boolean | undefined,
    memoryEnabled: agent.memoryEnabled as boolean | undefined,
    // Optional number fields
    toolTimeoutSeconds: agent.toolTimeoutSeconds as number | null | undefined,
    maxToolResponseSize: agent.maxToolResponseSize as number | null | undefined,
    maxThinkingChain: agent.maxThinkingChain as number | null | undefined,
    // Provider
    provider: agent.provider,
    // Complex fields with proper type casting
    toolIdToAgentSpecificToolContext: (agent.toolIdToAgentSpecificToolContext || {}) as Partial<
      Record<string, AgentToolContext>
    >,
    securityConfig: agent.securityConfig as AgentSecurityConfig | undefined,
    providerSettings: agent.providerSettings as ProviderModelSettings | undefined,
    examplePhrases: normalizeExamplePhrases(
      agent.examplePhrases as Array<string | AgentExamplePhrase> | undefined
    ),
    introductionPhrases: normalizeIntroductionPhrases(
      (agent as { introductionPhrases?: unknown }).introductionPhrases
    ),
    fillerPhrases: normalizeIntroductionPhrases(
      (agent as { fillerPhrases?: unknown }).fillerPhrases
    ),
    wakeWords: normalizeIntroductionPhrases((agent as { wakeWords?: unknown }).wakeWords),
    assets: normalizeAgentAssets(agent.assets as AgentAsset[] | undefined),
    avatarEmotions: normalizeAvatarTraits((agent as { avatarEmotions?: unknown }).avatarEmotions),
    avatarActions: normalizeAvatarTraits((agent as { avatarActions?: unknown }).avatarActions),
    scenarios: normalizeAgentScenarios(agent.scenarios as AgentScenario[] | undefined),
    importSource: agent.importSource,
  };
};

export const useAgentStore = create<AgentState>()(
  crossWindowSync<AgentState>('agent-store', {
    // Only sync the agents array, not actions or currentAgentId (UI state)
    include: ['agents'],
  })((set, get) => ({
    agents: [], // Will be loaded from backend REST API
    currentAgentId: null, // Will be set after loading agents
    upsertAgentFromConfig: (agentConfig: ApiAgent) => {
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
        introductionPhrases: [],
        fillerPhrases: [],
        assets: [],
        avatarEmotions: [],
        avatarActions: [],
        scenarios: [],
        scope,
      };
      set(state => ({ agents: [agent, ...state.agents], currentAgentId: id }));
      return agent;
    },
    deleteAgent: async (id: string) => {
      // Persist deletion to backend (IPC or REST depending on environment)
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'delete', agentId: id },
        x_aglit_tool_reason: 'UI: Delete agent',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to delete agent');
      }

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
    setAgentTools: (id: string, toolIds: string[]) => {
      set(state => ({ agents: state.agents.map(a => (a.id === id ? { ...a, toolIds } : a)) }));
    },
    setAgentToolContext: (id: string, toolId: string, context: Partial<AgentToolContext>) => {
      set(state => ({
        agents: state.agents.map(a =>
          a.id === id
            ? {
                ...a,
                toolIdToAgentSpecificToolContext: {
                  ...a.toolIdToAgentSpecificToolContext,
                  [toolId]: {
                    ...(a.toolIdToAgentSpecificToolContext?.[toolId] ?? {}),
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
    setAgentWakeWords: (id: string, wakeWords: string[]) => {
      set(state => ({
        agents: state.agents.map(a => (a.id === id ? { ...a, wakeWords } : a)),
      }));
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
  }))
);

initializeAgents(updater => useAgentStore.setState(updater));
