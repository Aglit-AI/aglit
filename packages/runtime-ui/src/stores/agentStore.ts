import {
  normalizeExamplePhraseList,
  type AgentToolContext as ToolAgentToolContext,
  type AvatarTraitItem as ApiAvatarTraitItem,
} from '@aglit-ai/types';
import { create } from 'zustand';

import { runtimeAPI } from '../api/runtime-api';
import { privateNativeRuntimeConfiguredAgent, isPrivateNativeRuntimeView } from '../api/private-native-runtime';
import { getRemoteSessionToken } from '../config/api-auth-storage';
import { executeTool } from '../hooks/useToolsAPI';
import { getRemoteRuntime } from '../config/remote-runtime';
import { crossWindowSync } from './crossWindowSync';
import { ensureAgentName } from '../utils/agentName';
import { buildManagedSourceStableKey, resolveManagedAgentSource } from '../utils/aglitWorkspace';
import { isCanonicalRemoteDeviceSurfacePath } from '../utils/remoteSurfaceScope';
import { useRemoteScopeStore } from './remoteScopeStore';
import type { ApiAgent, ApiKey } from '../types/api';

const ROOT_AGENT_FILLER_PHRASES = ['Give me a second...'];

// Helper function to get tool context with fallback to default

type AgentScope = 'local' | 'personal' | 'team' | 'organization';

export type AvatarTraitSource = 'system' | 'custom';
export type AvatarTraitItem = ApiAvatarTraitItem;

type AgentAsset = NonNullable<ApiAgent['assets']>[number];
type AgentExamplePhrase = NonNullable<ApiAgent['examplePhrases']>[number];
type AgentSecurityConfig = NonNullable<ApiAgent['securityConfig']>;
type BaseAgentToolContext = NonNullable<ApiAgent['toolIdToAgentSpecificToolContext']>[string];
export type AgentToolContext = BaseAgentToolContext & ToolAgentToolContext;

// UI Agent type extends OpenAPI schema with UI-only fields
export interface Agent extends ApiAgent {
  // UI-specific fields not in the API schema
  successCriteria?: string;
  failureCriteria?: string;
  riskInstructions?: string;
  greetingPhrases?: string[];
  scope?: AgentScope;
  apiKeys?: ApiKey[];
}

const AGENTS_MEMORY_CACHE_MS = 30000;
let agentsLastLoadedAt = 0;
let agentsLoadPromise: Promise<void> | null = null;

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
  refreshAgents: (options?: { force?: boolean }) => Promise<void>;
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

const DEFAULT_FILLER_PHRASES = ROOT_AGENT_FILLER_PHRASES.map(phrase => phrase.trim()).filter(
  phrase => phrase.length > 0
);

const normalizeFillerPhrases = (phrases: unknown): string[] => {
  const configured = normalizeIntroductionPhrases(phrases);
  return configured.length > 0 ? configured : [...DEFAULT_FILLER_PHRASES];
};

const normalizeAvatarTraits = (traits: unknown): ApiAvatarTraitItem[] => {
  if (!Array.isArray(traits)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: ApiAvatarTraitItem[] = [];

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

const toTimestamp = (value: unknown): number => {
  if (typeof value !== 'string') {
    return 0;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const shouldPreferAgent = (candidate: Agent, current: Agent): boolean => {
  const candidateVersion =
    typeof (candidate as { version?: unknown }).version === 'number'
      ? ((candidate as { version?: number }).version ?? 0)
      : 0;
  const currentVersion =
    typeof (current as { version?: unknown }).version === 'number'
      ? ((current as { version?: number }).version ?? 0)
      : 0;
  if (candidateVersion !== currentVersion) {
    return candidateVersion > currentVersion;
  }

  const candidateUpdatedAt = toTimestamp((candidate as { updatedAt?: unknown }).updatedAt);
  const currentUpdatedAt = toTimestamp((current as { updatedAt?: unknown }).updatedAt);
  if (candidateUpdatedAt !== currentUpdatedAt) {
    return candidateUpdatedAt > currentUpdatedAt;
  }

  return candidate.id.localeCompare(current.id) > 0;
};

const dedupeAgents = (agents: Agent[]): Agent[] => {
  const deduped = new Map<string, Agent>();

  for (const agent of agents) {
    const stableKey =
      buildManagedSourceStableKey(resolveManagedAgentSource(agent), agent.id) || agent.id;
    const existing = deduped.get(stableKey);
    if (!existing || shouldPreferAgent(agent, existing)) {
      deduped.set(stableKey, agent);
    }
  }

  return Array.from(deduped.values());
};

const isRemoteChatEnv = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const runtime = getRemoteRuntime();
  const params = new URLSearchParams(window.location?.search ?? '');
  const surfaceParam = params.get('surface');
  if (typeof surfaceParam === 'string' && surfaceParam.trim().toLowerCase() === 'home') {
    return false;
  }
  return runtime.enabled;
};

const isRemoteControlSurface = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const pathname = window.location?.pathname ?? '';
  if (isCanonicalRemoteDeviceSurfacePath(pathname)) {
    return true;
  }

  try {
    const params = new URLSearchParams(window.location?.search ?? '');
    const surfaceParam = params.get('surface')?.trim().toLowerCase();
    return surfaceParam === 'computer' || surfaceParam === 'terminal';
  } catch {
    return false;
  }
};

const loadAgentsFromRemoteApi = async (): Promise<Agent[]> => {
  if (typeof window === 'undefined') {
    return [];
  }

  if (isRemoteControlSurface()) {
    return [];
  }

  const runtime = getRemoteRuntime();
  const remoteScope = useRemoteScopeStore.getState();
  const canUseWorkspaceBootstrapFallback = Boolean(
    remoteScope.activeContext && runtime.authReady
  );
  if (runtime.enabled && !getRemoteSessionToken() && !canUseWorkspaceBootstrapFallback) {
    return [];
  }
  if (runtime.enabled && !runtime.authReady && Boolean(remoteScope.deviceId)) {
    return [];
  }

  try {
    const payload = await runtimeAPI.listAgents();
    const remoteAgents: ApiAgent[] = [];
    if (Array.isArray(payload.agents)) {
      for (const agent of payload.agents) {
        if (agent === null || typeof agent !== 'object') {
          continue;
        }
        const candidateId = (agent as { id?: unknown }).id;
        if (typeof candidateId !== 'string' || candidateId.length <= 0) {
          continue;
        }
        remoteAgents.push(agent as ApiAgent);
      }
    } else {
      const fallbackAgent = (payload as { agent?: { id?: string; [key: string]: unknown } }).agent;
      if (fallbackAgent) {
        remoteAgents.push(fallbackAgent as ApiAgent);
      }
    }
    const agents = remoteAgents.map(agent => mapAgentConfigToAgent(agent));

    if (agents.length > 0) {
      return dedupeAgents(agents);
    }
  } catch (error) {
    console.warn('[AgentStore] Failed remote agent load:', error);
  }

  return [];
};

// Load agents from backend unified API with fallback
const loadAgentsFromBackend = async (): Promise<Agent[]> => {
  if (isPrivateNativeRuntimeView()) {
    // Read the one configured agent through the existing owner-bound SDK routes.
    // p1_agent manages arbitrary agents and is deliberately unavailable here.
    const agentId = await privateNativeRuntimeConfiguredAgent();
    const agent = await runtimeAPI.getAgent(agentId);
    if (!agent || agent.id !== agentId) throw new Error('Original mini computer agent required');
    return [mapAgentConfigToAgent(agent)];
  }
  const runtime = getRemoteRuntime();
  if (runtime.enabled && !runtime.authReady) {
    return [];
  }
  if (isRemoteChatEnv()) {
    return loadAgentsFromRemoteApi();
  }

  try {
    const result = await executeTool({
      toolName: 'p1_agent',
      args: { action: 'list' },
      x_aglit_ai_tool_reason: 'UI: Load agents',
    });
    if (!result.success || !result.data) {
      throw new Error(result.error || 'Failed to load agents');
    }
    const rawAgents = (result.data as { agents?: Array<unknown> }).agents ?? [];
    const agents: Agent[] = (rawAgents as Array<{ id?: string; [key: string]: unknown }>)
      .filter(
        (agent): agent is { id: string; [key: string]: unknown } =>
          typeof agent.id === 'string' && agent.id.length > 0
      )
      .map((agent: { id: string; [key: string]: unknown }) =>
        mapAgentConfigToAgent(agent as ApiAgent & { id: string })
      );

    return dedupeAgents(agents);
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
  return {
    ...agent,
    toolIds: normalizeToolIds(agent.toolIds ?? []),
    examplePhrases: normalizeExamplePhrases(
      agent.examplePhrases as Array<string | AgentExamplePhrase> | undefined
    ),
    introductionPhrases: normalizeIntroductionPhrases(
      (agent as { introductionPhrases?: unknown }).introductionPhrases
    ),
    fillerPhrases: normalizeFillerPhrases((agent as { fillerPhrases?: unknown }).fillerPhrases),
    wakeWords: normalizeIntroductionPhrases((agent as { wakeWords?: unknown }).wakeWords),
    assets: normalizeAgentAssets(agent.assets as AgentAsset[] | undefined),
    avatarEmotions: normalizeAvatarTraits((agent as { avatarEmotions?: unknown }).avatarEmotions),
    avatarActions: normalizeAvatarTraits((agent as { avatarActions?: unknown }).avatarActions),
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
        fillerPhrases: [...DEFAULT_FILLER_PHRASES],
        assets: [],
        avatarEmotions: [],
        avatarActions: [],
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
        x_aglit_ai_tool_reason: 'UI: Delete agent',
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
    refreshAgents: async (options?: { force?: boolean }) => {
      const now = Date.now();
      if (
        options?.force !== true &&
        get().agents.length > 0 &&
        now - agentsLastLoadedAt < AGENTS_MEMORY_CACHE_MS
      ) {
        return;
      }
      if (agentsLoadPromise) {
        return agentsLoadPromise;
      }
      agentsLoadPromise = (async () => {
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
          agentsLastLoadedAt = Date.now();
        }
      })().finally(() => {
        agentsLoadPromise = null;
      });
      return agentsLoadPromise;
    },
  }))
);

initializeAgents(updater => useAgentStore.setState(updater));
