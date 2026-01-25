import type { AgentConfig, Provider } from '@aglit-ai/types';
import { ALWAYS_ENABLED_TOOL_IDS, normalizeProviderInput } from '@aglit-ai/types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { container } from 'tsyringe';

import * as crypto from 'crypto';
import type { AgentManagementService } from '../agent/agent-management-service';
import { readSuggestedPhrases } from '../agent/agent-suggested-phrases-storage';
import { buildWaitForMessageMacroContext } from '../agent/system-macro-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import { SystemSettingsService } from '../system-settings-service';
import { WarmSessionManager } from '../core/warm-session-manager';
import { getActiveProviderInvocations } from './chat-orchestrator-service';
import { PendingUserMessageService } from './pending-user-message-service';

// Prewarm generates a greeting so it's ready when user opens the chat.
// The greeting is visible and the session finalizes normally.
interface PrewarmPhrases {
  introPhrase: string | null;
  examplePhrases: string[];
}

const DEFAULT_PREWARM_POOL_SIZE = Math.max(
  1,
  Number.parseInt(process.env.AGLIT_PREWARM_POOL_SIZE ?? '1', 10) || 1
);
const PREWARM_INFLIGHT = new Set<string>();
const PREWARM_BACKOFF_MS = Math.max(
  30_000,
  Number.parseInt(process.env.AGLIT_PREWARM_BACKOFF_MS ?? '300000', 10) || 300_000
);
const PREWARM_BACKOFF = new Map<string, { until: number; reason: string }>();

const getPrewarmBackoff = (agentId: string): { until: number; reason: string } | null => {
  const entry = PREWARM_BACKOFF.get(agentId);
  if (!entry) {
    return null;
  }
  if (entry.until > Date.now()) {
    return entry;
  }
  PREWARM_BACKOFF.delete(agentId);
  return null;
};

const setPrewarmBackoff = (agentId: string, reason: string, ms = PREWARM_BACKOFF_MS): void => {
  PREWARM_BACKOFF.set(agentId, { until: Date.now() + ms, reason });
  console.warn(`⚠️ [Prewarm] Backing off ${agentId} for ${ms}ms (${reason})`);
};

const buildPrewarmQuery = (phrases: PrewarmPhrases): string => {
  const parts: string[] = [];

  if (phrases.introPhrase) {
    parts.push(
      `Call p1_system with action: "finalize" and finalMessage set to "${phrases.introPhrase}".`
    );
  } else {
    parts.push('Call p1_system with action: "finalize" and finalMessage set to a brief greeting.');
  }

  // Finalize immediately - finalize now waits for next message automatically.
  if (phrases.examplePhrases.length > 0) {
    const phrasesJson = JSON.stringify(phrases.examplePhrases);
    parts.push(`Include followUpSuggestions: ${phrasesJson}.`);
  }

  parts.push('Do this immediately in the first turn. Do not call other tools or output text.');

  return parts.join(' ');
};

const shouldShowPrewarmTranscript = (): boolean =>
  process.env.AGLIT_SHOW_PREWARM_TRANSCRIPT === '1';

/**
 * Get the frontmost app's bundle ID (appId).
 * Returns null if desktop service is unavailable or no frontmost app found.
 */
const getFrontmostAppId = async (): Promise<string | null> => {
  try {
    if (!container.isRegistered(DesktopService)) {
      return null;
    }
    const desktopService = container.resolve(DesktopService);
    const apps = await desktopService.listRunningApplications();
    if (!apps) {
      return null;
    }
    const frontmost = apps.find(app => app.frontmost === true);
    return frontmost?.appId ?? null;
  } catch {
    return null;
  }
};

/**
 * Get sample utterances from tools that match the frontmost app.
 * Returns up to 3 unique phrases from tools with matching appId.
 */
const getContextAwarePhrases = async (frontmostAppId: string | null): Promise<string[]> => {
  if (!frontmostAppId) {
    return [];
  }

  try {
    if (!container.isRegistered(LocalToolsProviderService)) {
      return [];
    }
    const localToolsProvider = container.resolve(LocalToolsProviderService);
    const customTools = await localToolsProvider.getCustomTools();

    const phrases: string[] = [];
    const seen = new Set<string>();

    for (const tool of customTools) {
      // Check if tool matches the frontmost app
      if (tool.tool.appId !== frontmostAppId) {
        continue;
      }

      // Extract sample utterances
      const utterances = tool.tool.sampleUtterances;
      if (!Array.isArray(utterances)) {
        continue;
      }

      for (const utterance of utterances) {
        const phrase =
          typeof utterance === 'string'
            ? utterance
            : typeof utterance === 'object' && utterance !== null && 'phrase' in utterance
              ? (utterance as { phrase?: string }).phrase
              : null;

        if (phrase && phrase.trim() && !seen.has(phrase.toLowerCase())) {
          seen.add(phrase.toLowerCase());
          // Remove {query} placeholders for cleaner suggestions
          const cleanPhrase = phrase.replace(/\{[^}]+\}/g, '').trim();
          if (cleanPhrase.length > 3) {
            phrases.push(cleanPhrase);
          }
        }

        if (phrases.length >= 3) {
          break;
        }
      }

      if (phrases.length >= 3) {
        break;
      }
    }

    return phrases;
  } catch (error) {
    console.warn(`⚠️ [Prewarm] Failed to get context-aware phrases:`, error);
    return [];
  }
};

/**
 * Get the best intro phrase and example phrases for an agent:
 * 1. First try context-aware phrases based on frontmost app
 * 2. Then try suggested phrases (learned from previous sessions)
 * 3. Fall back to agent's configured phrases
 */
const getPrewarmPhrases = async (agent: AgentConfig): Promise<PrewarmPhrases> => {
  let introPhrase: string | null = null;
  let examplePhrases: string[] = [];

  // Get context-aware phrases based on frontmost app
  const frontmostAppId = await getFrontmostAppId();
  const contextPhrases = await getContextAwarePhrases(frontmostAppId);

  if (contextPhrases.length > 0) {
    console.log(
      `[Prewarm] Found ${contextPhrases.length} context-aware phrases for frontmost app: ${frontmostAppId}`
    );
  }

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

  // Merge context-aware phrases with example phrases (context-aware first, up to 3 total)
  if (contextPhrases.length > 0) {
    const seen = new Set(examplePhrases.map(p => p.toLowerCase()));
    const merged: string[] = [];

    // Add context-aware phrases first (prioritized)
    for (const phrase of contextPhrases) {
      if (!seen.has(phrase.toLowerCase())) {
        merged.push(phrase);
        seen.add(phrase.toLowerCase());
      }
      if (merged.length >= 3) break;
    }

    // Fill remaining slots with existing example phrases
    for (const phrase of examplePhrases) {
      if (merged.length >= 3) break;
      if (!seen.has(phrase.toLowerCase())) {
        merged.push(phrase);
        seen.add(phrase.toLowerCase());
      } else if (!merged.includes(phrase)) {
        // Add if it wasn't already added from context phrases
        merged.push(phrase);
      }
      if (merged.length >= 3) break;
    }

    examplePhrases = merged.slice(0, 3);
  }

  return { introPhrase, examplePhrases };
};

const resolvePrewarmAgents = (agents: AgentConfig[]): AgentConfig[] =>
  agents.filter(agent => agent.prewarmOnStartup === true && agent.disabled !== true);

// Grace period before deleting stale sessions (ms) - allows invocation to register
const STALE_SESSION_GRACE_PERIOD_MS = 30_000;

const deleteStaleSession = async (sessionsRoot: string, sessionId: string): Promise<void> => {
  try {
    const sessionPath = path.join(sessionsRoot, sessionId);
    await fs.rm(sessionPath, { recursive: true, force: true });
    console.log(`🗑️ [Prewarm] Deleted stale prewarm session ${sessionId}`);
  } catch (error) {
    console.warn(`⚠️ [Prewarm] Failed to delete stale session ${sessionId}:`, error);
  }
};

const isSessionTooNewToDelete = (createdAt: string | undefined): boolean => {
  if (!createdAt) return false;
  try {
    const createdTime = new Date(createdAt).getTime();
    const now = Date.now();
    return now - createdTime < STALE_SESSION_GRACE_PERIOD_MS;
  } catch {
    return false;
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
          updatedAt?: string;
          createdAt?: string;
        };
        if (parsed.hiddenUntilUserMessage === true) {
          // Don't delete sessions that are too new - invocation may not have registered yet
          const tooNew = isSessionTooNewToDelete(parsed.createdAt);

          if (pendingUserMessageService.hasWaiter(entry.name)) {
            if (activeSessionIds.has(entry.name)) {
              count += 1;
            } else if (!tooNew) {
              // Stale: has waiter but no active invocation - delete it
              void deleteStaleSession(sessionsRoot, entry.name);
            } else {
              // Too new to determine if stale, count it as in-flight
              count += 1;
            }
            continue;
          }

          if (parsed.awaitingUserMessage === true) {
            if (!tooNew) {
              // Stale: awaiting user message but no waiter - delete it
              void deleteStaleSession(sessionsRoot, entry.name);
            }
            continue;
          }

          if (activeSessionIds.has(entry.name)) {
            // Prewarm invocation in flight (not finalized yet).
            count += 1;
          } else if (!tooNew) {
            // Stale: hidden but no active invocation - delete it
            void deleteStaleSession(sessionsRoot, entry.name);
          } else {
            // Too new to determine if stale, count it as in-flight
            count += 1;
          }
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

const resolveProvider = (value?: string | null): Provider | null =>
  normalizeProviderInput(value ?? undefined);

const initSession = async (
  agent: AgentConfig,
  storageManager: FileStorageManager
): Promise<string | null> => {
  try {
    const systemSettingsService = container.resolve(SystemSettingsService);
    const warmSessionManager = container.resolve(WarmSessionManager);
    const systemSettings = await systemSettingsService.getSettings().catch(() => null);

    const agentProvider = resolveProvider(agent.providerSettings?.chatProvider);
    const systemProvider = resolveProvider(systemSettings?.providerSettings?.chatProvider);
    const normalizedProvider = agentProvider ?? systemProvider;
    const providerSource = agentProvider ? 'agent' : systemProvider ? 'system' : null;

    if (!normalizedProvider || !providerSource) {
      console.warn(`⚠️ [Prewarm] No provider configured for ${agent.id}`);
      return null;
    }

    const normalizedModel =
      agent.providerSettings?.chatModel ?? systemSettings?.providerSettings?.chatModel ?? null;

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
      createdAt: now,
      updatedAt: now,
      context: null,
      hiddenUntilUserMessage: true,
      toolIds: toolIdsSnapshot,
    };

    await fs.writeFile(
      path.join(sessionPath, 'session-config.json'),
      JSON.stringify(sessionConfig, null, 2),
      'utf-8'
    );

    return sessionId;
  } catch (error) {
    console.warn(
      `⚠️ [Prewarm] Failed to init session for ${agent.id}:`,
      error instanceof Error ? error.message : error
    );
    return null;
  }
};

const startPrewarmInvocation = async (agent: AgentConfig, sessionId: string): Promise<boolean> => {
  const internalPort = process.env.SERVER_PORT || process.env.PORT || '49117';
  const phrases = await getPrewarmPhrases(agent);
  const prewarmQuery = buildPrewarmQuery(phrases);

  console.log(
    `[Prewarm] Starting invocation for ${agent.id} with intro: ${phrases.introPhrase ? `"${phrases.introPhrase.substring(0, 50)}..."` : '(default)'}, suggestions: ${phrases.examplePhrases.length}`
  );

  try {
    const response = await fetch(
      `http://localhost:${internalPort}/chats/stream?agentId=${encodeURIComponent(agent.id)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify({
          query: prewarmQuery,
          sessionId,
          suppressUserMessageLog: !shouldShowPrewarmTranscript(), // Show prewarm query only when toggled
          prewarm: true, // Use minimal prompt and tools for faster greeting
        }),
      }
    );

    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => '');
      console.warn(
        `⚠️ [Prewarm] Failed to invoke prewarm session for ${agent.id}: ${response.status} ${errorText}`
      );
      return false;
    }

    // Drain SSE in background - the greeting will complete and finalize.
    void (async () => {
      try {
        const reader = response.body?.getReader();
        if (!reader) return;
        while (true) {
          const { done } = await reader.read();
          if (done) break;
        }
        try {
          const storageManager = container.resolve<FileStorageManager>('FileStorageManager');
          const sessionPath = storageManager.getFullFilePath(
            ['agents', agent.id, 'sessions', sessionId],
            { ensureParent: false }
          );
          const sessionConfigPath = path.join(sessionPath, 'session-config.json');
          const rawConfig = await fs.readFile(sessionConfigPath, 'utf-8');
          const parsed = JSON.parse(rawConfig) as {
            awaitingUserMessage?: boolean;
            hiddenUntilUserMessage?: boolean;
          };
          if (parsed.hiddenUntilUserMessage === false) {
            return;
          }
          if (parsed.awaitingUserMessage !== true) {
            // Don't retry - just log. Retrying can cause runaway loops on rate limits.
            console.warn(
              `⚠️ [Prewarm] Session ${sessionId} did not finalize for ${agent.id} (not retrying)`
            );
          }
        } catch (error) {
          console.warn(`⚠️ [Prewarm] Failed to verify prewarm finalize for ${agent.id}:`, error);
        }
      } catch (error) {
        console.warn(`⚠️ [Prewarm] Prewarm stream ended unexpectedly for ${agent.id}:`, error);
      }
    })();

    return true;
  } catch (error) {
    console.warn(
      `⚠️ [Prewarm] Failed to invoke prewarm session for ${agent.id}:`,
      error instanceof Error ? error.message : error
    );
    return false;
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
}): Promise<string | null> {
  const inflightKey = options.agentId;
  if (PREWARM_INFLIGHT.has(inflightKey)) {
    console.log(`[Prewarm] Skipping ${options.agentId} - prewarm already in flight`);
    return null;
  }
  PREWARM_INFLIGHT.add(inflightKey);

  const { agentManagementService, storageManager, agentId } = options;
  const minCount = Math.max(1, options.minCount ?? 1);

  try {
    const agent = await agentManagementService.getAgent(agentId);
    if (!agent) {
      console.warn(`⚠️ [Prewarm] Agent not found: ${agentId}`);
      return null;
    }

    // Only prewarm agents with prewarmOnStartup enabled
    if (agent.prewarmOnStartup !== true || agent.disabled === true) {
      return null;
    }

    const awaitingCount = await countAwaitingPrewarmSessions(agentId, storageManager);
    if (awaitingCount >= minCount) {
      console.log(`[Prewarm] Skipping ${agentId} - pool satisfied (${awaitingCount}/${minCount})`);
      return null;
    }

    const sessionId = await initSession(agent, storageManager);
    if (!sessionId) {
      return null;
    }

    const success = await startPrewarmInvocation(agent, sessionId);
    if (!success) {
      console.warn(`⚠️ [Prewarm] Failed to invoke prewarm session for ${agentId}`);
      return null;
    }

    console.log(`✅ [Prewarm] Created new prewarmed session for ${agentId} (${sessionId})`);
    return sessionId;
  } catch (error) {
    console.warn(
      `⚠️ [Prewarm] Failed to create prewarm session for ${agentId}:`,
      error instanceof Error ? error.message : error
    );
    return null;
  } finally {
    PREWARM_INFLIGHT.delete(inflightKey);
  }
}

// Track in-flight ensurePrewarmPoolForAgent calls to prevent concurrent pool fills
const ENSURE_POOL_INFLIGHT = new Set<string>();

// Delay in ms before starting prewarm to avoid competing with user sessions
// This prevents quota exhaustion from concurrent API calls
const PREWARM_INITIAL_DELAY_MS = 3000;
// Additional delay per active invocation
const PREWARM_PER_ACTIVE_DELAY_MS = 5000;
const PREWARM_WAIT_MAX_RETRIES = 12; // Max 60 seconds wait

export async function ensurePrewarmPoolForAgent(options: {
  agentManagementService: AgentManagementService;
  storageManager: FileStorageManager;
  agentId: string;
  minCount?: number;
}): Promise<void> {
  const { agentManagementService, storageManager, agentId } = options;

  // Prevent concurrent calls for the same agent
  if (ENSURE_POOL_INFLIGHT.has(agentId)) {
    console.log(`[Prewarm] Skipping ensurePrewarmPoolForAgent for ${agentId} - already in flight`);
    return;
  }
  ENSURE_POOL_INFLIGHT.add(agentId);

  try {
    // Initial delay to let the user invocation get a head start
    console.log(
      `[Prewarm] Waiting ${PREWARM_INITIAL_DELAY_MS}ms before checking pool for ${agentId}...`
    );
    await new Promise(resolve => setTimeout(resolve, PREWARM_INITIAL_DELAY_MS));

    // Wait for active invocations to complete before starting prewarm
    // This prevents quota exhaustion from concurrent API calls
    let waitRetries = 0;
    while (waitRetries < PREWARM_WAIT_MAX_RETRIES) {
      const activeInvocations = getActiveProviderInvocations(true);
      if (activeInvocations.length === 0) {
        break;
      }
      console.log(
        `[Prewarm] Waiting for ${activeInvocations.length} active invocation(s) to complete before prewarm...`
      );
      await new Promise(resolve => setTimeout(resolve, PREWARM_PER_ACTIVE_DELAY_MS));
      waitRetries++;
    }

    const minCount = Math.max(1, options.minCount ?? DEFAULT_PREWARM_POOL_SIZE);
    let awaitingCount = await countAwaitingPrewarmSessions(agentId, storageManager);
    let attempts = 0;

    while (awaitingCount < minCount && attempts < minCount) {
      attempts += 1;
      const created = await createPrewarmSession({
        agentManagementService,
        storageManager,
        agentId,
        minCount,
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
  const minCount = Math.max(1, options.minCount ?? DEFAULT_PREWARM_POOL_SIZE);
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
