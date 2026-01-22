import type { AgentConfig, Provider } from '@aglit-ai/types';
import { normalizeProviderInput } from '@aglit-ai/types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { container } from 'tsyringe';

import * as crypto from 'crypto';
import type { AgentManagementService } from '../agent/agent-management-service';
import { readSuggestedPhrases } from '../agent/agent-suggested-phrases-storage';
import type { FileStorageManager } from '../core/file-storage-manager';
import { SystemSettingsService } from '../system-settings-service';
import { WarmSessionManager } from '../core/warm-session-manager';

// Prewarm generates a greeting so it's ready when user opens the chat.
// The greeting is visible and the session finalizes normally.
interface PrewarmPhrases {
  introPhrase: string | null;
  examplePhrases: string[];
}

const buildPrewarmQuery = (phrases: PrewarmPhrases): string => {
  const parts: string[] = [];

  if (phrases.introPhrase) {
    parts.push(`Speak this exact intro phrase using p1_avatar: "${phrases.introPhrase}".`);
  } else {
    parts.push('Greet the user briefly using p1_avatar speak action.');
  }

  // Finalize immediately - finalize now waits for next message automatically
  if (phrases.examplePhrases.length > 0) {
    const phrasesJson = JSON.stringify(phrases.examplePhrases);
    parts.push(
      `Then finalize with the greeting as finalMessage and these followUpSuggestions: ${phrasesJson}`
    );
  } else {
    parts.push('Then finalize with the greeting as finalMessage.');
  }

  return parts.join(' ');
};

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
  agents.filter(agent => agent.prewarmOnStartup === true && agent.disabled !== true);

/**
 * Check if there's already a prewarmed session awaiting for this agent.
 */
const hasAwaitingPrewarmSession = async (
  agentId: string,
  storageManager: FileStorageManager
): Promise<boolean> => {
  try {
    const sessionsRoot = storageManager.getFullFilePath(['agents', agentId, 'sessions'], {
      ensureParent: false,
    });
    const entries = await fs.readdir(sessionsRoot, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const configPath = path.join(sessionsRoot, entry.name, 'session-config.json');
      try {
        const rawConfig = await fs.readFile(configPath, 'utf-8');
        const parsed = JSON.parse(rawConfig) as {
          awaitingUserMessage?: boolean;
          hiddenUntilUserMessage?: boolean;
        };
        if (parsed.awaitingUserMessage === true && parsed.hiddenUntilUserMessage === true) {
          return true;
        }
      } catch {
        continue;
      }
    }
    return false;
  } catch {
    return false;
  }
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
          suppressUserMessageLog: true, // Hide the system query, greeting will be visible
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
}): Promise<string | null> {
  const { agentManagementService, storageManager, agentId } = options;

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

    // Skip if there's already an awaiting prewarmed session
    const hasAwaiting = await hasAwaitingPrewarmSession(agentId, storageManager);
    if (hasAwaiting) {
      console.log(`[Prewarm] Skipping ${agentId} - already has awaiting session`);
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
  }
}

export async function prewarmAgentSessions(options: {
  agentManagementService: AgentManagementService;
  storageManager: FileStorageManager;
}): Promise<void> {
  const { agentManagementService, storageManager } = options;
  const agents = await agentManagementService.getAllAgents(true);
  const targets = resolvePrewarmAgents(agents);

  if (targets.length === 0) {
    return;
  }

  console.log(`[Prewarm] Starting ${targets.length} prewarmed session(s)...`);

  await Promise.all(
    targets.map(async agent => {
      // Skip if there's already an awaiting prewarmed session
      const hasAwaiting = await hasAwaitingPrewarmSession(agent.id, storageManager);
      if (hasAwaiting) {
        console.log(`[Prewarm] Skipping ${agent.id} - already has awaiting session`);
        return;
      }

      const sessionId = await initSession(agent, storageManager);
      if (!sessionId) {
        return;
      }

      // Session is visible from the start - greeting will be shown to user
      const success = await startPrewarmInvocation(agent, sessionId);

      if (!success) {
        console.warn(`⚠️ [Prewarm] Failed to invoke prewarm session for ${agent.id}`);
        return;
      }

      console.log(`✅ [Prewarm] Session ready for ${agent.id} (${sessionId})`);
    })
  );
}
