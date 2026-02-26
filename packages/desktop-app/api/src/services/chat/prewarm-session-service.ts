import type { AgentConfig } from '@aglit-ai/types';
import {
  ALWAYS_ENABLED_TOOL_IDS,
  ROOT_AGENT_ID,
  normalizeProviderInput,
  type Provider,
} from '@aglit-ai/types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { container } from 'tsyringe';

import * as crypto from 'crypto';
import { AgentManagementService } from '../agent/agent-management-service';
import { getFrontmostAppsContext } from '../agent/frontmost-window-context-service';
import { readSuggestedPhrases } from '../agent/agent-suggested-phrases-storage';
import { buildWaitForMessageMacroContext } from '../agent/system-macro-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { DesktopService } from '../core/desktop-automation-service';
import { formatFrontmostWindowSummary } from '../core/window/window-recording-service';
import { ScreenVisionService } from '../vision/screen-vision-service';
import { SystemSettingsService } from '../system-settings-service';
import { WarmSessionManager } from '../core/warm-session-manager';
import { getActiveProviderInvocations, invokeSession } from './chat-orchestrator-service';
import { PendingUserMessageService } from './pending-user-message-service';
import { waitForPrewarmAwaitingMessage } from './prewarm-awaiting-message';
import { writeSessionConfigFile } from './session-config-utils';

// Prewarm generates a greeting so it's ready when user opens the chat.
// The greeting is visible and the session responds normally.
interface PrewarmPhrases {
  introPhrase: string | null;
  examplePhrases: string[];
}

const DEFAULT_PREWARM_POOL_SIZE = Math.max(
  1,
  Number.parseInt(process.env.AGLIT_PREWARM_POOL_SIZE ?? '1', 10) || 1
);
const MAX_PREWARM_POOL_SIZE = 4;
const DEBUG_PREWARM = process.env.AGLIT_DEBUG_PREWARM === '1';
const PREWARM_BACKOFF_MS = Math.max(
  30_000,
  Number.parseInt(process.env.AGLIT_PREWARM_BACKOFF_MS ?? '300000', 10) || 300_000
);
const PREWARM_ERROR_BACKOFF_MS = 30_000;

// ============================================================================
// HMR-SAFE STATE STORAGE
// ============================================================================
// Module-level Sets/Maps are lost when Vite HMR reloads this file. By storing
// them on globalThis, we preserve inflight tracking and backoff state across
// reloads so the prewarm pool doesn't double-create or lose backoff entries.
// ============================================================================
interface PrewarmHMRState {
  inflight: Set<string>;
  backoff: Map<string, { until: number; reason: string }>;
  ensurePoolInflight: Set<string>;
  knownAwaitingByAgent: Map<string, Set<string>>;
  lastCreatedAtByAgent: Map<string, number>;
  invocationAttemptsByAgent: Map<string, number[]>;
  ipcFailureStateByAgent: Map<string, { consecutive: number; lastDetectedAt: number }>;
}

const PREWARM_HMR_KEY = '__aglit_prewarm_session_hmr_state__';
const prewarmGlobal = globalThis as unknown as { [PREWARM_HMR_KEY]?: PrewarmHMRState };

if (!prewarmGlobal[PREWARM_HMR_KEY]) {
  prewarmGlobal[PREWARM_HMR_KEY] = {
    inflight: new Set<string>(),
    backoff: new Map<string, { until: number; reason: string }>(),
    ensurePoolInflight: new Set<string>(),
    knownAwaitingByAgent: new Map<string, Set<string>>(),
    lastCreatedAtByAgent: new Map<string, number>(),
    invocationAttemptsByAgent: new Map<string, number[]>(),
    ipcFailureStateByAgent: new Map<string, { consecutive: number; lastDetectedAt: number }>(),
  };
}

const prewarmHmrState = prewarmGlobal[PREWARM_HMR_KEY];
const PREWARM_INFLIGHT = prewarmHmrState.inflight;
const PREWARM_BACKOFF = prewarmHmrState.backoff;
const KNOWN_AWAITING = prewarmHmrState.knownAwaitingByAgent;
const PREWARM_LAST_CREATED_AT = prewarmHmrState.lastCreatedAtByAgent;
const PREWARM_INVOCATION_ATTEMPTS = prewarmHmrState.invocationAttemptsByAgent;
const PREWARM_IPC_FAILURE_STATE = prewarmHmrState.ipcFailureStateByAgent;

const PREWARM_MAX_BACKGROUND_INVOCATIONS = Math.max(
  1,
  Number.parseInt(process.env.AGLIT_PREWARM_MAX_BACKGROUND_INVOCATIONS ?? '4', 10) || 4
);
const PREWARM_BACKGROUND_INVOCATION_WINDOW_MS = Math.max(
  30_000,
  Number.parseInt(process.env.AGLIT_PREWARM_BACKGROUND_INVOCATION_WINDOW_MS ?? '900000', 10) ||
    900_000
);
const PREWARM_BACKGROUND_INVOCATION_COOLDOWN_MS = Math.max(
  60_000,
  Number.parseInt(process.env.AGLIT_PREWARM_BACKGROUND_INVOCATION_COOLDOWN_MS ?? '1800000', 10) ||
    1_800_000
);
const PREWARM_IPC_FAILURE_THRESHOLD = Math.max(
  1,
  Number.parseInt(process.env.AGLIT_PREWARM_IPC_FAILURE_THRESHOLD ?? '2', 10) || 2
);
const PREWARM_IPC_FAILURE_BACKOFF_MS = Math.max(
  30_000,
  Number.parseInt(process.env.AGLIT_PREWARM_IPC_FAILURE_BACKOFF_MS ?? '300000', 10) || 300_000
);
const PREWARM_IPC_CIRCUIT_BREAKER_MS = Math.max(
  60_000,
  Number.parseInt(process.env.AGLIT_PREWARM_IPC_CIRCUIT_BREAKER_MS ?? '3600000', 10) || 3_600_000
);
const LOCAL_SDK_IPC_FAILURE_PATTERNS = [
  /local sdk ipc connection closed/i,
  /ipc connection appears to be closed/i,
  /mcp server connection/i,
  /connection issue with the system tools/i,
];

const registerKnownAwaiting = (agentId: string, sessionId: string): void => {
  if (!agentId || !sessionId) {
    return;
  }
  const set = KNOWN_AWAITING.get(agentId) ?? new Set<string>();
  set.add(sessionId);
  KNOWN_AWAITING.set(agentId, set);
};

export const clearKnownAwaiting = (agentId: string, sessionId: string): void => {
  const set = KNOWN_AWAITING.get(agentId);
  if (!set) {
    return;
  }
  set.delete(sessionId);
  if (set.size === 0) {
    KNOWN_AWAITING.delete(agentId);
  }
};

export const getKnownAwaitingSessions = (agentId: string): string[] => {
  const set = KNOWN_AWAITING.get(agentId);
  return set ? Array.from(set) : [];
};
const logPrewarmDebug = (...args: unknown[]): void => {
  if (DEBUG_PREWARM) {
    console.log('[Prewarm][Debug]', ...args);
  }
};

const getPrewarmBackoff = (agentId: string): { until: number; reason: string } | null => {
  const entry = PREWARM_BACKOFF.get(agentId);
  if (!entry) {
    return null;
  }
  if (entry.until > Date.now()) {
    return entry;
  }
  PREWARM_BACKOFF.delete(agentId);
  logPrewarmDebug(`Backoff expired for ${agentId}`);
  return null;
};

const setPrewarmBackoff = (agentId: string, reason: string, ms = PREWARM_BACKOFF_MS): void => {
  PREWARM_BACKOFF.set(agentId, { until: Date.now() + ms, reason });
  console.warn(`⚠️ [Prewarm] Backing off ${agentId} for ${ms}ms (${reason})`);
};

const pruneInvocationAttempts = (agentId: string, now = Date.now()): number[] => {
  const attempts = PREWARM_INVOCATION_ATTEMPTS.get(agentId) ?? [];
  const recent = attempts.filter(ts => now - ts <= PREWARM_BACKGROUND_INVOCATION_WINDOW_MS);
  PREWARM_INVOCATION_ATTEMPTS.set(agentId, recent);
  return recent;
};

const canConsumeBackgroundInvocationBudget = (agentId: string): boolean => {
  const recent = pruneInvocationAttempts(agentId);
  if (recent.length < PREWARM_MAX_BACKGROUND_INVOCATIONS) {
    return true;
  }
  setPrewarmBackoff(
    agentId,
    `background invocation budget exhausted (${recent.length}/${PREWARM_MAX_BACKGROUND_INVOCATIONS} in ${Math.round(
      PREWARM_BACKGROUND_INVOCATION_WINDOW_MS / 1000
    )}s)`,
    PREWARM_BACKGROUND_INVOCATION_COOLDOWN_MS
  );
  return false;
};

const recordBackgroundInvocationAttempt = (agentId: string): void => {
  const now = Date.now();
  const recent = pruneInvocationAttempts(agentId, now);
  recent.push(now);
  PREWARM_INVOCATION_ATTEMPTS.set(agentId, recent);
};

const resetIpcFailureState = (agentId: string): void => {
  const existing = PREWARM_IPC_FAILURE_STATE.get(agentId);
  if (existing && existing.consecutive > 0) {
    console.log(`✅ [Prewarm] Cleared Local SDK IPC failure streak for ${agentId}`);
  }
  PREWARM_IPC_FAILURE_STATE.delete(agentId);
};

const registerIpcFailure = (agentId: string): void => {
  const previous = PREWARM_IPC_FAILURE_STATE.get(agentId) ?? { consecutive: 0, lastDetectedAt: 0 };
  const next = previous.consecutive + 1;
  PREWARM_IPC_FAILURE_STATE.set(agentId, { consecutive: next, lastDetectedAt: Date.now() });
  if (next >= PREWARM_IPC_FAILURE_THRESHOLD) {
    setPrewarmBackoff(
      agentId,
      `Local SDK IPC unavailable (${next} consecutive prewarm failures; circuit open)`,
      PREWARM_IPC_CIRCUIT_BREAKER_MS
    );
    return;
  }
  setPrewarmBackoff(
    agentId,
    `Local SDK IPC unavailable (${next}/${PREWARM_IPC_FAILURE_THRESHOLD})`,
    PREWARM_IPC_FAILURE_BACKOFF_MS
  );
};

const detectLocalSdkIpcFailure = async (
  agentId: string,
  sessionId: string,
  storageManager: FileStorageManager
): Promise<boolean> => {
  try {
    const sessionPath = storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId], {
      ensureParent: false,
    });
    const candidates = [
      path.join(sessionPath, 'conversation.jsonl'),
      path.join(sessionPath, 'terminal-assets', 'system.ansi'),
      path.join(sessionPath, '.claude-debug', `${sessionId}.log`),
    ];
    for (const filePath of candidates) {
      try {
        const raw = await fs.readFile(filePath, 'utf-8');
        const tail = raw.slice(-24_000);
        if (LOCAL_SDK_IPC_FAILURE_PATTERNS.some(pattern => pattern.test(tail))) {
          return true;
        }
      } catch {
        // Ignore missing/unreadable artifacts.
      }
    }
  } catch {
    // Ignore path resolution failures.
  }
  return false;
};

const isProviderBusy = (provider: string, agentId?: string): boolean => {
  const target = provider.toLowerCase();
  const active = getActiveProviderInvocations(false).filter(entry => {
    const entryProvider = typeof entry.provider === 'string' ? entry.provider.toLowerCase() : '';
    const status = entry.status ?? 'active';
    if (entryProvider !== target || status === 'ended') {
      return false;
    }
    if (entry.prewarm === true) {
      return false;
    }
    return true;
  });

  if (active.length === 0) {
    return false;
  }

  if (agentId) {
    return active.some(entry => entry.agentId === agentId);
  }

  return true;
};

interface PrewarmContext {
  frontMostApps?: string | null;
  frontMostAppTitle?: string | null;
}

const buildPrewarmQuery = (phrases: PrewarmPhrases, context?: PrewarmContext): string => {
  const parts: string[] = [];

  const introText = phrases.introPhrase?.trim() ?? '';
  const exampleList =
    phrases.examplePhrases.length > 0 ? JSON.stringify(phrases.examplePhrases) : null;
  if (introText) {
    parts.push(
      `Call p1_system with action: "wait_for_message" immediately and include greetingText: ${JSON.stringify(
        introText
      )}${exampleList ? ` and examplePhrases: ${exampleList}` : ''}. Do not respond or greet yet.`
    );
  } else if (exampleList) {
    parts.push(
      `Call p1_system with action: "wait_for_message" immediately and include examplePhrases: ${exampleList}. Do not respond or greet yet.`
    );
  } else {
    parts.push(
      'Call p1_system with action: "wait_for_message" immediately. Do not respond or greet yet.'
    );
  }

  // Include resolved frontmost app context (or fall back to macros)
  if (context?.frontMostApps) {
    const contextLines = [
      `frontMostApps: ${context.frontMostApps}`,
      context.frontMostAppTitle ? `frontMostAppTitle: ${context.frontMostAppTitle}` : null,
    ]
      .filter(Boolean)
      .join('\n');
    parts.push(`Context for generating suggestions:\n${contextLines}`);
  } else {
    const macroContext = buildWaitForMessageMacroContext();
    parts.push(`Context for generating suggestions:\n${macroContext}`);
  }

  parts.push(
    'When wait_for_message returns recommendedCustomTools, prioritize matching custom tools first. When wait_for_message returns recommendedSkills, treat those skills as your primary workflow instructions. Execute matching skills before any p1_custom describe/list or p1_mcp search/list discovery unless recommendedCustomTools are already provided.'
  );

  // Provide context for the eventual follow-up suggestions once the user message arrives.
  if (phrases.examplePhrases.length > 0) {
    const phrasesJson = JSON.stringify(phrases.examplePhrases);
    parts.push(
      `When you receive the next user message, include followUpSuggestions based on the frontmost app context above. If no relevant app-specific suggestions, use these defaults: ${phrasesJson}.`
    );
  } else {
    parts.push(
      'When you receive the next user message, include followUpSuggestions based on the frontmost app and recommended skills context above.'
    );
  }

  parts.push(
    'For ALL providers (Codex, Claude, Gemini, Qwen): after you complete the next user request, the final tool call MUST be p1_system action "respond_to_user". Use action "request_clarification" only when unresolved todos remain and user input is required.'
  );

  parts.push('Do this immediately in the first turn. Do not call other tools or output text.');

  return parts.join(' ');
};

const shouldShowPrewarmTranscript = (): boolean =>
  process.env.AGLIT_SHOW_PREWARM_TRANSCRIPT === '1';

/**
 * Get the best intro phrase and example phrases for an agent:
 * 1. First try suggested phrases (learned from previous sessions)
 * 2. Fall back to agent's configured phrases
 */
const getPrewarmPhrases = async (agent: AgentConfig): Promise<PrewarmPhrases> => {
  let introPhrase: string | null = null;
  let examplePhrases: string[] = [];

  try {
    // Try suggested phrases first (personalized from previous sessions)
    const suggested = await readSuggestedPhrases(agent.id);
    if (suggested?.introductionPhrase?.trim()) {
      introPhrase = suggested.introductionPhrase.trim();
    }
    if (suggested?.examplePhrases?.length) {
      examplePhrases = suggested.examplePhrases
        .map(p => (typeof p === 'string' ? p : p.phrase))
        .filter(p => p?.trim())
        .slice(0, 3);
    }
  } catch (error) {
    console.warn(`⚠️ [Prewarm] Failed to read suggested phrases for ${agent.id}:`, error);
  }

  // Fall back to configured intro phrase if no suggested one
  if (!introPhrase) {
    const configuredIntro = agent.introductionPhrases?.[0];
    if (configuredIntro?.trim()) {
      introPhrase = configuredIntro.trim();
    }
  }

  // Fall back to configured example phrases if no suggested ones
  if (examplePhrases.length === 0 && agent.examplePhrases?.length) {
    examplePhrases = agent.examplePhrases
      .map(p => (typeof p === 'string' ? p : p.phrase))
      .filter((p): p is string => !!p?.trim())
      .slice(0, 3);
  }

  return { introPhrase, examplePhrases };
};

const resolvePrewarmAgents = (agents: AgentConfig[]): AgentConfig[] =>
  agents.filter(
    agent =>
      (agent.prewarmOnStartup === true || agent.id === ROOT_AGENT_ID) && agent.disabled !== true
  );

// Max age for prewarmed sessions before they're considered stale and replaced.
// Keep these warm longer to avoid cold starts when the pool refreshes on demand.
const PREWARM_MAX_AGE_MS = 60 * 60 * 1000;
const PREWARM_MIN_CREATE_INTERVAL_MS = Math.max(
  2_000,
  Number.parseInt(process.env.AGLIT_PREWARM_MIN_CREATE_INTERVAL_MS ?? '2000', 10) || 2_000
);
// 24 hours - max time to wait for a prewarmed session to receive a message before cleanup
const PREWARM_REHYDRATE_WAIT_TIMEOUT_MS = 24 * 60 * 60 * 1000;

const deleteStaleSession = async (
  agentId: string,
  sessionsRoot: string,
  sessionId: string
): Promise<void> => {
  try {
    const sessionPath = path.join(sessionsRoot, sessionId);
    await fs.rm(sessionPath, { recursive: true, force: true });
    clearKnownAwaiting(agentId, sessionId);
    console.log(`🗑️ [Prewarm] Deleted stale prewarm session ${sessionId}`);
  } catch (error) {
    console.warn(`⚠️ [Prewarm] Failed to delete stale session ${sessionId}:`, error);
  }
};

const isSessionTooOld = (createdAt: string | undefined): boolean => {
  if (!createdAt) return false;
  try {
    const createdTime = new Date(createdAt).getTime();
    return Date.now() - createdTime > PREWARM_MAX_AGE_MS;
  } catch {
    return false;
  }
};

const resolveProvider = (value?: string | null): Provider | null =>
  normalizeProviderInput(value ?? undefined);

const normalizeModel = (value?: string | null): string | null => {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const resolveExpectedProviderSettings = async (
  agentId: string
): Promise<{
  provider: Provider | null;
  model: string | null;
  agentVersion: number | null;
}> => {
  try {
    const agentManagementService = container.resolve(AgentManagementService);
    const systemSettingsService = container.resolve(SystemSettingsService);
    const [agent, systemSettings] = await Promise.all([
      agentManagementService.getAgent(agentId).catch(() => null),
      systemSettingsService.getSettings().catch(() => null),
    ]);

    const agentProvider = resolveProvider(agent?.providerSettings?.chatProvider);
    const systemProvider = resolveProvider(systemSettings?.providerSettings?.chatProvider);
    const provider = agentProvider ?? systemProvider ?? null;
    const model = normalizeModel(
      agent?.providerSettings?.chatModel ?? systemSettings?.providerSettings?.chatModel ?? null
    );
    const agentVersion = typeof agent?.version === 'number' ? agent.version : null;

    return { provider, model, agentVersion };
  } catch {
    return { provider: null, model: null, agentVersion: null };
  }
};

const countAwaitingPrewarmSessions = async (
  agentId: string,
  storageManager: FileStorageManager
): Promise<number> => {
  try {
    const activeSessionIds = new Set(
      getActiveProviderInvocations(true).map(invocation => invocation.sessionId)
    );
    const pendingUserMessageService = container.resolve(PendingUserMessageService);
    const expectedSettings = await resolveExpectedProviderSettings(agentId);
    if (!expectedSettings.provider) {
      return 0;
    }
    const known = KNOWN_AWAITING.get(agentId);
    if (known && known.size > 0) {
      let knownCount = 0;
      const sessionsRoot = storageManager.getFullFilePath(['agents', agentId, 'sessions'], {
        ensureParent: false,
      });
      for (const sessionId of Array.from(known)) {
        const configPath = path.join(sessionsRoot, sessionId, 'session-config.json');
        try {
          const rawConfig = await fs.readFile(configPath, 'utf-8');
          const parsed = JSON.parse(rawConfig) as {
            hiddenUntilUserMessage?: boolean;
            awaitingUserMessage?: boolean;
            prewarmClaimedAt?: string | null;
            providerSettings?: { chatProvider?: string; chatModel?: string | null };
          };
          if (parsed.hiddenUntilUserMessage !== true || parsed.prewarmClaimedAt) {
            clearKnownAwaiting(agentId, sessionId);
            continue;
          }
          const configProvider = resolveProvider(parsed?.providerSettings?.chatProvider);
          const configModel = normalizeModel(parsed?.providerSettings?.chatModel ?? null);
          const configVersion =
            typeof (parsed as { agentVersion?: unknown })?.agentVersion === 'number'
              ? (parsed as { agentVersion: number }).agentVersion
              : null;
          const providerMatches = configProvider === expectedSettings.provider;
          const modelMatches = configModel === expectedSettings.model;
          const versionMatches =
            expectedSettings.agentVersion === null
              ? true
              : configVersion === expectedSettings.agentVersion;
          if (!providerMatches || !modelMatches || !versionMatches) {
            clearKnownAwaiting(agentId, sessionId);
            continue;
          }
          const isActiveInvocation = activeSessionIds.has(sessionId);
          const isReadyForClaim = parsed.awaitingUserMessage === true;
          let hasWaiter = pendingUserMessageService.hasWaiter(sessionId);
          if (!hasWaiter && !isActiveInvocation) {
            pendingUserMessageService.ensureWaiter(sessionId, PREWARM_REHYDRATE_WAIT_TIMEOUT_MS);
            hasWaiter = true;
          }
          if (isActiveInvocation || isReadyForClaim) {
            knownCount += 1;
          }
        } catch {
          clearKnownAwaiting(agentId, sessionId);
        }
      }
      if (knownCount > 0) {
        return knownCount;
      }
    }
    const sessionsRoot = storageManager.getFullFilePath(['agents', agentId, 'sessions'], {
      ensureParent: false,
    });
    const entries = await fs.readdir(sessionsRoot, { withFileTypes: true });
    let count = 0;

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const configPath = path.join(sessionsRoot, entry.name, 'session-config.json');
      try {
        const rawConfig = await fs.readFile(configPath, 'utf-8');
        const parsed = JSON.parse(rawConfig) as {
          awaitingUserMessage?: boolean;
          hiddenUntilUserMessage?: boolean;
          prewarmClaimedAt?: string | null;
          updatedAt?: string;
          createdAt?: string;
          providerSettings?: { chatProvider?: string; chatModel?: string | null };
          agentVersion?: number | null;
        };
        if (parsed.hiddenUntilUserMessage === true && !parsed.prewarmClaimedAt) {
          const isActiveInvocation = activeSessionIds.has(entry.name);
          const configProvider = resolveProvider(parsed?.providerSettings?.chatProvider);
          const configModel = normalizeModel(parsed?.providerSettings?.chatModel ?? null);
          const configVersion =
            typeof parsed?.agentVersion === 'number' ? parsed.agentVersion : null;
          const providerMatches = configProvider === expectedSettings.provider;
          const modelMatches = configModel === expectedSettings.model;
          const versionMatches =
            expectedSettings.agentVersion === null
              ? true
              : configVersion === expectedSettings.agentVersion;

          if (!providerMatches || !modelMatches || !versionMatches) {
            if (!isActiveInvocation) {
              pendingUserMessageService.cancelWaiters(entry.name);
              void deleteStaleSession(agentId, sessionsRoot, entry.name);
            }
            continue;
          }

          const createdAt = parsed?.createdAt ? Date.parse(parsed.createdAt) : NaN;
          const timestamp = Number.isFinite(createdAt) ? createdAt : 0;

          // Delete prewarmed sessions older than PREWARM_MAX_AGE_MS so they get
          // replaced with fresh ones that have up-to-date frontmost app context.
          if (isSessionTooOld(parsed.createdAt) && !isActiveInvocation) {
            pendingUserMessageService.cancelWaiters(entry.name);
            void deleteStaleSession(agentId, sessionsRoot, entry.name);
            continue;
          }

          let hasWaiter = pendingUserMessageService.hasWaiter(entry.name);
          if (!hasWaiter && !isActiveInvocation) {
            pendingUserMessageService.ensureWaiter(entry.name, PREWARM_REHYDRATE_WAIT_TIMEOUT_MS);
            hasWaiter = true;
          }
          if (isActiveInvocation || parsed.awaitingUserMessage === true) {
            registerKnownAwaiting(agentId, entry.name);
            count += 1;
          }
          continue;
        }
      } catch {
        continue;
      }
    }
    return count;
  } catch {
    return 0;
  }
};

/**
 * Check if there's already a prewarmed session awaiting for this agent.
 */
const hasAwaitingPrewarmSession = async (
  agentId: string,
  storageManager: FileStorageManager
): Promise<boolean> => {
  return (await countAwaitingPrewarmSessions(agentId, storageManager)) > 0;
};

const initSession = async (
  agent: AgentConfig,
  storageManager: FileStorageManager,
  options?: {
    providerOverride?: Provider | null;
    modelOverride?: string | null;
  }
): Promise<string | null> => {
  try {
    const systemSettingsService = container.resolve(SystemSettingsService);
    const warmSessionManager = container.resolve(WarmSessionManager);
    const systemSettings = await systemSettingsService.getSettings().catch(() => null);

    const agentProvider = resolveProvider(agent.providerSettings?.chatProvider);
    const systemProvider = resolveProvider(systemSettings?.providerSettings?.chatProvider);
    const overrideProvider =
      options?.providerOverride && resolveProvider(options.providerOverride)
        ? resolveProvider(options.providerOverride)
        : null;
    const normalizedProvider = overrideProvider ?? agentProvider ?? systemProvider;
    const providerSource = overrideProvider
      ? 'session'
      : agentProvider
        ? 'agent'
        : systemProvider
          ? 'system'
          : null;

    if (!normalizedProvider || !providerSource) {
      console.warn(`⚠️ [Prewarm] No provider configured for ${agent.id}`);
      return null;
    }

    const normalizedModel =
      options?.modelOverride ??
      agent.providerSettings?.chatModel ??
      systemSettings?.providerSettings?.chatModel ??
      null;

    // Skip warm session manager for prewarm - we want a fresh session for the greeting
    void warmSessionManager; // Silence unused warning

    const sessionId = crypto.randomUUID();
    const sessionPath = storageManager.getFullFilePath(
      ['agents', agent.id, 'sessions', sessionId],
      { ensureParent: true }
    );

    await fs.mkdir(sessionPath, { recursive: true });
    await fs.writeFile(path.join(sessionPath, 'conversation.jsonl'), '', 'utf-8');

    const toolIdsSnapshot = Array.isArray(agent.toolIds)
      ? Array.from(
          new Set([
            ...agent.toolIds.filter(id => typeof id === 'string' && id.trim().length > 0),
            ...ALWAYS_ENABLED_TOOL_IDS,
          ])
        )
      : [...ALWAYS_ENABLED_TOOL_IDS];

    const now = new Date().toISOString();
    const sessionConfig = {
      providerSettings: {
        chatProvider: normalizedProvider,
        chatModel: normalizedModel,
        visionProvider: normalizedProvider,
        visionModel: normalizedModel,
      },
      providerSource,
      visionProviderSource: providerSource,
      agentVersion: typeof agent.version === 'number' ? agent.version : null,
      createdAt: now,
      updatedAt: now,
      context: null,
      hiddenUntilUserMessage: true,
      toolIds: toolIdsSnapshot,
    };

    await writeSessionConfigFile(path.join(sessionPath, 'session-config.json'), sessionConfig);

    return sessionId;
  } catch (error) {
    console.warn(
      `⚠️ [Prewarm] Failed to init session for ${agent.id}:`,
      error instanceof Error ? error.message : error
    );
    return null;
  }
};

const resolvePrewarmContext = async (
  sessionId: string | null
): Promise<PrewarmContext | undefined> => {
  try {
    const systemSettingsService = container.resolve(SystemSettingsService);
    const proactiveEnabled = await systemSettingsService.isProactiveAgentModeEnabled();
    if (!proactiveEnabled) {
      return undefined;
    }
    const allowPrewarmVision = process.env.AGLIT_FRONTMOST_VISION_PREWARM === '1';
    if (!allowPrewarmVision) {
      return undefined;
    }

    const desktopService = container.resolve(DesktopService);
    const screenVisionService = container.resolve(ScreenVisionService);
    const summary =
      (await getFrontmostAppsContext({
        desktopService,
        screenVisionService,
        maxApps: 10,
        sessionId: sessionId ?? undefined,
        allowCapture: true,
        captureOnce: true,
      })) ?? formatFrontmostWindowSummary(await desktopService.getWindows(), { maxApps: 10 });
    if (!summary) {
      return undefined;
    }

    return {
      frontMostApps: summary.label,
      frontMostAppTitle: summary.title,
    };
  } catch {
    return undefined;
  }
};

type PrewarmInvocationResult = 'ready' | 'claimed' | 'failed';

const PREWARM_AWAITING_MESSAGE_TIMEOUT_MS = Math.max(
  1500,
  Number.parseInt(process.env.AGLIT_PREWARM_AWAITING_MESSAGE_TIMEOUT_MS ?? '45000', 10) || 45_000
);
const PREWARM_AWAITING_MESSAGE_POLL_MS = Math.max(
  50,
  Number.parseInt(process.env.AGLIT_PREWARM_AWAITING_MESSAGE_POLL_MS ?? '50', 10) || 50
);

const startPrewarmInvocation = async (
  agent: AgentConfig,
  sessionId: string
): Promise<PrewarmInvocationResult> => {
  const phrases = await getPrewarmPhrases(agent);
  const prewarmContext = await resolvePrewarmContext(sessionId);
  const prewarmQuery = buildPrewarmQuery(phrases, prewarmContext);

  console.log(
    `[Prewarm] Starting invocation for ${agent.id} with intro: ${phrases.introPhrase ? `"${phrases.introPhrase.substring(0, 50)}..."` : '(default)'}, suggestions: ${phrases.examplePhrases.length}`
  );

  try {
    const invoked = await invokeSession({
      agentId: agent.id,
      sessionId,
      query: prewarmQuery,
      suppressUserMessageLog: !shouldShowPrewarmTranscript(), // Show prewarm query only when toggled
      recordUserMessage: false,
      prewarm: true, // Use minimal prompt and tools for faster greeting
    });

    if (!invoked) {
      console.warn(`⚠️ [Prewarm] Failed to invoke prewarm session for ${agent.id}`);
      return 'failed';
    }

    try {
      const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
      const sessionPath = storageManager.getFullFilePath(
        ['agents', agent.id, 'sessions', sessionId],
        { ensureParent: false }
      );
      const sessionConfigPath = path.join(sessionPath, 'session-config.json');
      const waitResult = await waitForPrewarmAwaitingMessage(sessionConfigPath, {
        timeoutMs: PREWARM_AWAITING_MESSAGE_TIMEOUT_MS,
        pollMs: PREWARM_AWAITING_MESSAGE_POLL_MS,
      });
      if (waitResult.status === 'claimed') {
        console.warn(
          `⚠️ [Prewarm] Session ${sessionId} was claimed before prewarm finalized for ${agent.id}`
        );
        return 'claimed';
      }
      if (waitResult.status === 'ready') {
        return 'ready';
      }
      console.warn(
        `⚠️ [Prewarm] Session ${sessionId} did not respond for ${agent.id} (not retrying)`,
        {
          awaitingUserMessage: waitResult.lastParsed?.awaitingUserMessage ?? null,
          hiddenUntilUserMessage: waitResult.lastParsed?.hiddenUntilUserMessage ?? null,
          waitedMs: PREWARM_AWAITING_MESSAGE_TIMEOUT_MS,
        }
      );
      return 'failed';
    } catch (error) {
      console.warn(`⚠️ [Prewarm] Failed to verify prewarm response for ${agent.id}:`, error);
      return 'failed';
    }
  } catch (error) {
    console.warn(
      `⚠️ [Prewarm] Failed to invoke prewarm session for ${agent.id}:`,
      error instanceof Error ? error.message : error
    );
    return 'failed';
  }
};

/**
 * Create a single prewarmed session for an agent.
 * This is called when a prewarmed session is consumed to replenish the pool.
 * Skips creation if there's already an awaiting prewarmed session.
 */
export async function createPrewarmSession(options: {
  agentManagementService: AgentManagementService;
  storageManager: FileStorageManager;
  agentId: string;
  minCount?: number;
  providerOverride?: Provider | null;
  modelOverride?: string | null;
}): Promise<string | null> {
  const inflightKey = options.agentId;
  if (PREWARM_INFLIGHT.has(inflightKey)) {
    console.log(`[Prewarm] Skipping ${options.agentId} - prewarm already in flight`);
    return null;
  }
  PREWARM_INFLIGHT.add(inflightKey);

  const { agentManagementService, storageManager, agentId } = options;
  const minCount = Math.min(
    MAX_PREWARM_POOL_SIZE,
    Math.max(1, options.minCount ?? DEFAULT_PREWARM_POOL_SIZE)
  );

  try {
    const lastCreatedAt = PREWARM_LAST_CREATED_AT.get(agentId) ?? 0;
    if (Date.now() - lastCreatedAt < PREWARM_MIN_CREATE_INTERVAL_MS) {
      console.warn(
        `⚠️ [Prewarm] Skipping ${agentId} - last prewarm created ${Math.round(
          (Date.now() - lastCreatedAt) / 60_000
        )} minutes ago`
      );
      return null;
    }

    const backoff = getPrewarmBackoff(agentId);
    if (backoff) {
      console.warn(
        `⚠️ [Prewarm] Skipping ${agentId} - backoff active (${backoff.reason}, ${Math.max(0, backoff.until - Date.now())}ms remaining)`
      );
      return null;
    }

    if (!canConsumeBackgroundInvocationBudget(agentId)) {
      console.warn(`⚠️ [Prewarm] Skipping ${agentId} - background invocation budget exhausted`);
      return null;
    }

    const agent = await agentManagementService.getAgent(agentId);
    if (!agent) {
      console.warn(`⚠️ [Prewarm] Agent not found: ${agentId}`);
      return null;
    }

    // Only prewarm agents with prewarmOnStartup enabled (always allow root-agent)
    if (
      (agent.prewarmOnStartup !== true && agent.id !== ROOT_AGENT_ID) ||
      agent.disabled === true
    ) {
      return null;
    }

    const awaitingCount = await countAwaitingPrewarmSessions(agentId, storageManager);
    if (awaitingCount >= minCount) {
      logPrewarmDebug(
        `Pool satisfied for ${agentId} (${awaitingCount}/${minCount}); skipping createPrewarmSession`
      );
      console.log(`[Prewarm] Skipping ${agentId} - pool satisfied (${awaitingCount}/${minCount})`);
      return null;
    }

    const sessionId = await initSession(agent, storageManager, {
      providerOverride: options.providerOverride ?? null,
      modelOverride: options.modelOverride ?? null,
    });
    if (!sessionId) {
      setPrewarmBackoff(agentId, 'prewarm init failed', PREWARM_ERROR_BACKOFF_MS);
      return null;
    }

    recordBackgroundInvocationAttempt(agentId);
    const result = await startPrewarmInvocation(agent, sessionId);
    if (result === 'failed') {
      const hadIpcFailure = await detectLocalSdkIpcFailure(agentId, sessionId, storageManager);
      if (hadIpcFailure) {
        console.warn(`⚠️ [Prewarm] Local SDK IPC failure detected during prewarm for ${agentId}`);
        registerIpcFailure(agentId);
        return null;
      }
      console.warn(`⚠️ [Prewarm] Failed to invoke prewarm session for ${agentId}`);
      setPrewarmBackoff(agentId, 'prewarm invocation failed', PREWARM_ERROR_BACKOFF_MS);
      return null;
    }
    if (result === 'claimed') {
      return null;
    }

    resetIpcFailureState(agentId);
    registerKnownAwaiting(agentId, sessionId);
    PREWARM_LAST_CREATED_AT.set(agentId, Date.now());
    console.log(`✅ [Prewarm] Created new prewarmed session for ${agentId} (${sessionId})`);
    return sessionId;
  } catch (error) {
    console.warn(
      `⚠️ [Prewarm] Failed to create prewarm session for ${agentId}:`,
      error instanceof Error ? error.message : error
    );
    setPrewarmBackoff(agentId, 'prewarm create failed', PREWARM_ERROR_BACKOFF_MS);
    return null;
  } finally {
    PREWARM_INFLIGHT.delete(inflightKey);
  }
}

// Track in-flight ensurePrewarmPoolForAgent calls to prevent concurrent pool fills
// (HMR-safe via prewarmHmrState)
const ENSURE_POOL_INFLIGHT = prewarmHmrState.ensurePoolInflight;

// Brief delay before starting prewarm replenishment to let the user session settle
const PREWARM_REPLENISH_DELAY_MS = Math.max(
  0,
  Number.parseInt(process.env.AGLIT_PREWARM_REPLENISH_DELAY_MS ?? '2000', 10) || 2_000
);

export async function ensurePrewarmPoolForAgent(options: {
  agentManagementService: AgentManagementService;
  storageManager: FileStorageManager;
  agentId: string;
  minCount?: number;
  providerOverride?: Provider | null;
  modelOverride?: string | null;
  urgent?: boolean;
}): Promise<void> {
  const { agentManagementService, storageManager, agentId } = options;
  const urgent = options.urgent === true;

  // Prevent concurrent calls for the same agent
  if (ENSURE_POOL_INFLIGHT.has(agentId)) {
    logPrewarmDebug(`ensurePrewarmPoolForAgent skipped for ${agentId}: already in flight`);
    console.log(`[Prewarm] Skipping ensurePrewarmPoolForAgent for ${agentId} - already in flight`);
    return;
  }
  ENSURE_POOL_INFLIGHT.add(agentId);

  try {
    const backoff = getPrewarmBackoff(agentId);
    if (backoff) {
      logPrewarmDebug(
        `ensurePrewarmPoolForAgent skipped for ${agentId}: backoff active (${backoff.reason})`
      );
      console.warn(
        `⚠️ [Prewarm] Skipping ensurePrewarmPoolForAgent for ${agentId} - backoff active (${backoff.reason}, ${Math.max(0, backoff.until - Date.now())}ms remaining)`
      );
      return;
    }
    const minCount = Math.min(
      MAX_PREWARM_POOL_SIZE,
      Math.max(1, options.minCount ?? DEFAULT_PREWARM_POOL_SIZE)
    );
    let awaitingCount = await countAwaitingPrewarmSessions(agentId, storageManager);
    logPrewarmDebug(`ensurePrewarmPoolForAgent ${agentId} pool=${awaitingCount}/${minCount}`);

    if (!urgent) {
      // Brief delay to let the user session settle before replenishing the pool.
      // The prewarm is a lightweight greeting call that can run alongside user sessions.
      await new Promise(resolve => setTimeout(resolve, PREWARM_REPLENISH_DELAY_MS));
    }

    const expectedSettings = await resolveExpectedProviderSettings(agentId);
    const expectedProvider = options.providerOverride ?? expectedSettings.provider ?? null;
    if (!urgent && expectedProvider && awaitingCount > 0 && isProviderBusy(expectedProvider)) {
      logPrewarmDebug(
        `ensurePrewarmPoolForAgent provider busy globally for ${agentId}: ${expectedProvider}`
      );
      console.warn(
        `⚠️ [Prewarm] Provider busy for ${agentId} (${expectedProvider}) - deferring refill (pool=${awaitingCount}/${minCount})`
      );
      // Avoid competing with active user traffic on the same provider across all agents.
      // We'll refill on the next trigger when the provider is less saturated.
      return;
    }
    let attempts = 0;

    while (awaitingCount < minCount && attempts < minCount) {
      attempts += 1;
      const created = await createPrewarmSession({
        agentManagementService,
        storageManager,
        agentId,
        minCount,
        providerOverride: options.providerOverride ?? null,
        modelOverride: options.modelOverride ?? null,
      });
      if (!created) {
        break;
      }
      awaitingCount = await countAwaitingPrewarmSessions(agentId, storageManager);
    }
  } finally {
    ENSURE_POOL_INFLIGHT.delete(agentId);
  }
}

export async function prewarmAgentSessions(options: {
  agentManagementService: AgentManagementService;
  storageManager: FileStorageManager;
  minCount?: number;
}): Promise<void> {
  const { agentManagementService, storageManager } = options;
  const minCount = Math.min(
    MAX_PREWARM_POOL_SIZE,
    Math.max(1, options.minCount ?? DEFAULT_PREWARM_POOL_SIZE)
  );
  const agents = await agentManagementService.getAllAgents(true);
  const targets = resolvePrewarmAgents(agents);

  if (targets.length === 0) {
    return;
  }

  console.log(`[Prewarm] Starting ${targets.length} prewarmed session(s)...`);

  await Promise.all(
    targets.map(async agent => {
      await ensurePrewarmPoolForAgent({
        agentManagementService,
        storageManager,
        agentId: agent.id,
        minCount,
      });
    })
  );
}

export async function clearPrewarmSessions(options: {
  storageManager: FileStorageManager;
  reason?: string;
}): Promise<number> {
  const { storageManager, reason } = options;
  const pendingUserMessageService = container.resolve(PendingUserMessageService);
  const activeSessionIds = new Set(
    getActiveProviderInvocations(true).map(invocation => invocation.sessionId)
  );
  const agentsRoot = storageManager.getFullFilePath(['agents'], { ensureParent: false });
  let cleared = 0;

  let agentEntries = [] as Array<import('fs').Dirent>;
  try {
    agentEntries = await fs.readdir(agentsRoot, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const agentEntry of agentEntries) {
    if (!agentEntry.isDirectory()) {
      continue;
    }
    const sessionsRoot = path.join(agentsRoot, agentEntry.name, 'sessions');
    let sessionEntries = [] as Array<import('fs').Dirent>;
    try {
      sessionEntries = await fs.readdir(sessionsRoot, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const sessionEntry of sessionEntries) {
      if (!sessionEntry.isDirectory()) {
        continue;
      }
      const sessionId = sessionEntry.name;
      if (activeSessionIds.has(sessionId)) {
        continue;
      }
      const sessionPath = path.join(sessionsRoot, sessionId);
      const configPath = path.join(sessionPath, 'session-config.json');
      try {
        const rawConfig = await fs.readFile(configPath, 'utf-8');
        const parsed = JSON.parse(rawConfig) as {
          hiddenUntilUserMessage?: boolean;
          prewarmClaimedAt?: string | null;
        };
        if (parsed.hiddenUntilUserMessage !== true || parsed.prewarmClaimedAt) {
          continue;
        }
      } catch {
        continue;
      }

      pendingUserMessageService.cancelWaiters(sessionId);
      await fs.rm(sessionPath, { recursive: true, force: true });
      cleared += 1;
    }
  }

  if (cleared > 0) {
    console.log(
      `🧹 [Prewarm] Cleared ${cleared} prewarmed session(s)${reason ? ` (${reason})` : ''}`
    );
  }

  return cleared;
}
