import * as crypto from 'crypto';
import { promises as fs } from 'fs';
import * as fsSync from 'fs';
import * as path from 'path';

import { ALWAYS_ENABLED_TOOL_IDS, type Provider } from '@aglit-ai/types';

import { AgentManagementService } from '../agent/agent-management-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { WarmSessionManager } from '../core/warm-session-manager';
import { SystemSettingsService } from '../system-settings-service';
import { ensurePrewarmPoolForAgent } from './prewarm-session-service';
import { getActiveProviderInvocations } from './chat-orchestrator-service';
import { PendingUserMessageService } from './pending-user-message-service';
import { updateSessionPrewarmState } from './chat-history-service';
import { writeSessionConfigFile } from './session-config-utils';

export interface InitSessionDeps {
  agentManagementService: AgentManagementService;
  storageManager: FileStorageManager;
  warmSessionManager: WarmSessionManager;
  systemSettingsService: SystemSettingsService;
  pendingUserMessageService: PendingUserMessageService;
}

export interface InitSessionParams {
  agentId: string;
  provider?: string;
  model?: string;
  context?: string | null;
}

export interface InitSessionResult {
  status: number;
  body: Record<string, any>;
}

const normalizeProvider = (provider: string | undefined): Provider | undefined => {
  if (!provider) return undefined;
  const normalized = provider.toLowerCase();
  if (normalized === 'anthropic') return 'claude';
  if (normalized === 'openai') return 'codex';
  if (normalized === 'google') return 'gemini';
  if (normalized === 'claude' || normalized === 'codex' || normalized === 'gemini') {
    return normalized as Provider;
  }
  return undefined;
};

// Wait for in-flight prewarm session to complete (max 15 seconds)
const PREWARM_WAIT_TIMEOUT_MS = 15000;
const PREWARM_WAIT_POLL_MS = 250;

async function waitForInflightPrewarm(
  sessionId: string,
  configPath: string,
  pendingUserMessageService: PendingUserMessageService
): Promise<boolean> {
  const startTime = Date.now();
  while (Date.now() - startTime < PREWARM_WAIT_TIMEOUT_MS) {
    try {
      const rawConfig = await fs.readFile(configPath, 'utf-8');
      const parsed = JSON.parse(rawConfig) as {
        awaitingUserMessage?: boolean;
        hiddenUntilUserMessage?: boolean;
      };
      if (parsed.awaitingUserMessage === true && pendingUserMessageService.hasWaiter(sessionId)) {
        return true; // Ready to use
      }
      if (!parsed.hiddenUntilUserMessage) {
        return false; // Session was used by something else
      }
    } catch {
      return false; // Config read error
    }
    await new Promise(resolve => setTimeout(resolve, PREWARM_WAIT_POLL_MS));
  }
  return false; // Timeout
}

export async function initializeAgentSession(
  params: InitSessionParams,
  deps: InitSessionDeps
): Promise<InitSessionResult> {
  const { agentId, provider, model, context } = params;
  const {
    agentManagementService,
    systemSettingsService,
    storageManager,
    warmSessionManager,
    pendingUserMessageService,
  } = deps;

  try {
    let sessionContext: string | null = null;
    if (context !== undefined && context !== null) {
      if (typeof context !== 'string') {
        return { status: 400, body: { error: 'context must be a string' } };
      }
      const trimmed = context.trim();
      sessionContext = trimmed.length > 0 ? trimmed : null;
    }

    const [agentConfig, systemSettings] = await Promise.all([
      agentManagementService.getAgent(agentId).catch((err: any) => {
        console.warn(`⚠️ [SessionInit] Failed to resolve agent for ${agentId}:`, err);
        return null;
      }),
      systemSettingsService.getSettings().catch(() => null),
    ]);
    let agentVersion: number | null = agentConfig?.version ?? null;

    let normalizedProvider: Provider;
    let providerSource: 'session' | 'agent' | 'system';
    if (provider) {
      normalizedProvider = normalizeProvider(provider) as Provider;
      providerSource = 'session';
    } else if (agentConfig?.providerSettings?.chatProvider) {
      normalizedProvider = normalizeProvider(agentConfig.providerSettings.chatProvider) as Provider;
      providerSource = 'agent';
    } else if (systemSettings?.providerSettings?.chatProvider) {
      normalizedProvider = normalizeProvider(
        systemSettings.providerSettings.chatProvider
      ) as Provider;
      providerSource = 'system';
    } else {
      return {
        status: 400,
        body: {
          error:
            'No provider configured. Please configure a provider in agent settings or system settings.',
        },
      };
    }

    let normalizedModel: string | null = null;
    if (model && model.trim()) {
      normalizedModel = model.trim();
    } else if (agentConfig?.providerSettings?.chatModel) {
      normalizedModel = agentConfig.providerSettings.chatModel;
    } else {
      normalizedModel = systemSettings?.providerSettings?.chatModel ?? null;
    }

    let prewarmedSessionId: string | null = null;
    let prewarmedConfig: {
      providerSettings?: { chatProvider?: string; chatModel?: string | null };
      providerSource?: 'session' | 'agent' | 'system';
      agentVersion?: number | null;
    } | null = null;
    if (!sessionContext) {
      try {
        const activeSessionIds = new Set(
          getActiveProviderInvocations(true).map(invocation => invocation.sessionId)
        );
        const sessionsRoot = storageManager.getFullFilePath(['agents', agentId, 'sessions'], {
          ensureParent: false,
        });
        const entries = await fs.readdir(sessionsRoot, { withFileTypes: true });
        let bestCandidate: { id: string; updatedAt: number } | null = null;
        let waiterlessCandidate: { id: string; updatedAt: number } | null = null;
        let inflightCandidate: { id: string; configPath: string; createdAt: number } | null = null;

        for (const entry of entries) {
          if (!entry.isDirectory()) {
            continue;
          }
          const configPath = path.join(sessionsRoot, entry.name, 'session-config.json');
          if (!fsSync.existsSync(configPath)) {
            continue;
          }
          let parsed: any = null;
          try {
            const rawConfig = await fs.readFile(configPath, 'utf-8');
            parsed = JSON.parse(rawConfig) as {
              awaitingUserMessage?: boolean;
              hiddenUntilUserMessage?: boolean;
              prewarmClaimedAt?: string | null;
              updatedAt?: string;
              createdAt?: string;
              providerSettings?: { chatProvider?: string; chatModel?: string | null };
              providerSource?: 'session' | 'agent' | 'system';
              agentVersion?: number | null;
            };
          } catch {
            continue;
          }

          if (!parsed?.hiddenUntilUserMessage || parsed?.prewarmClaimedAt) {
            continue;
          }

          // Session must be FULLY prewarmed: finalized and waiting for user message
          // awaitingUserMessage is set when finalize completes with waitForFollowUp
          if (!parsed?.awaitingUserMessage) {
            // Session is still prewarming (finalize hasn't completed yet)
            // Track it as an in-flight candidate if it has an active invocation
            if (activeSessionIds.has(entry.name)) {
              const createdAt = parsed?.createdAt ? Date.parse(parsed.createdAt) : NaN;
              const timestamp = Number.isFinite(createdAt) ? createdAt : 0;
              if (!inflightCandidate || timestamp > inflightCandidate.createdAt) {
                inflightCandidate = { id: entry.name, configPath, createdAt: timestamp };
              }
            }
            continue;
          }

          const hasWaiter = pendingUserMessageService.hasWaiter(entry.name);
          const isActiveInvocation = activeSessionIds.has(entry.name);

          const updatedAt = parsed?.updatedAt ? Date.parse(parsed.updatedAt) : NaN;
          const createdAt = parsed?.createdAt ? Date.parse(parsed.createdAt) : NaN;
          const timestamp = Number.isFinite(updatedAt)
            ? updatedAt
            : Number.isFinite(createdAt)
              ? createdAt
              : 0;

          if (hasWaiter) {
            if (!bestCandidate || timestamp > bestCandidate.updatedAt) {
              bestCandidate = { id: entry.name, updatedAt: timestamp };
              prewarmedConfig = parsed;
            }
          } else if (!bestCandidate && isActiveInvocation) {
            if (!waiterlessCandidate || timestamp > waiterlessCandidate.updatedAt) {
              waiterlessCandidate = { id: entry.name, updatedAt: timestamp };
            }
          }
        }

        prewarmedSessionId = bestCandidate?.id ?? null;
        if (!prewarmedSessionId && waiterlessCandidate) {
          prewarmedSessionId = waiterlessCandidate.id;
          console.warn(
            `⚠️ [SessionInit] Using prewarmed session ${waiterlessCandidate.id} without waiter`
          );
          try {
            const fallbackConfigPath = path.join(
              sessionsRoot,
              waiterlessCandidate.id,
              'session-config.json'
            );
            const rawConfig = await fs.readFile(fallbackConfigPath, 'utf-8');
            prewarmedConfig = JSON.parse(rawConfig);
          } catch {
            prewarmedConfig = null;
          }
        }

        // If no ready session found but there's an in-flight prewarm, wait for it
        if (!prewarmedSessionId && inflightCandidate) {
          console.log(
            `⏳ [SessionInit] Waiting for in-flight prewarm session ${inflightCandidate.id}...`
          );
          const ready = await waitForInflightPrewarm(
            inflightCandidate.id,
            inflightCandidate.configPath,
            pendingUserMessageService
          );
          if (ready) {
            prewarmedSessionId = inflightCandidate.id;
            // Re-read the config to get the provider settings
            try {
              const rawConfig = await fs.readFile(inflightCandidate.configPath, 'utf-8');
              prewarmedConfig = JSON.parse(rawConfig);
              console.log(
                `✅ [SessionInit] In-flight prewarm session ${inflightCandidate.id} is now ready`
              );
            } catch {
              prewarmedSessionId = null;
              prewarmedConfig = null;
            }
          } else {
            const stillActive = getActiveProviderInvocations(true).some(
              entry => entry.sessionId === inflightCandidate.id && entry.status === 'active'
            );
            if (stillActive) {
              try {
                const rawConfig = await fs.readFile(inflightCandidate.configPath, 'utf-8');
                prewarmedConfig = JSON.parse(rawConfig);
              } catch {
                prewarmedConfig = null;
              }
              prewarmedSessionId = inflightCandidate.id;
              console.log(
                `⏳ [SessionInit] Using in-flight prewarm session ${inflightCandidate.id} before waiter registration`
              );
            } else {
              console.log(
                `⚠️ [SessionInit] In-flight prewarm session ${inflightCandidate.id} did not complete in time`
              );
            }
          }
        }
      } catch (error) {
        console.warn('⚠️ [SessionInit] Failed to find prewarmed session:', error);
        prewarmedSessionId = null;
        prewarmedConfig = null;
      }
    }

    if (prewarmedSessionId) {
      const prewarmedProvider =
        normalizeProvider(prewarmedConfig?.providerSettings?.chatProvider) ?? normalizedProvider;
      const prewarmedModel =
        prewarmedConfig?.providerSettings?.chatModel ?? normalizedModel ?? null;
      const prewarmedVersion =
        typeof prewarmedConfig?.agentVersion === 'number'
          ? prewarmedConfig.agentVersion
          : agentVersion;

      // Replenish the prewarm pool in background (don't await)
      void ensurePrewarmPoolForAgent({
        agentManagementService,
        storageManager,
        agentId,
      }).catch(error => {
        console.warn(`⚠️ [SessionInit] Failed to replenish prewarm pool for ${agentId}:`, error);
      });

      console.log(`✅ [SessionInit] Using prewarmed session ${prewarmedSessionId} for ${agentId}`);
      try {
        const sessionPath = storageManager.getFullFilePath(
          ['agents', agentId, 'sessions', prewarmedSessionId],
          { ensureParent: false }
        );
        await updateSessionPrewarmState(sessionPath, {
          prewarmClaimedAt: new Date().toISOString(),
        });
      } catch (error) {
        console.warn(
          `⚠️ [SessionInit] Failed to mark prewarm session claimed (${prewarmedSessionId}):`,
          error
        );
      }
      return {
        status: 200,
        body: {
          success: true,
          sessionId: prewarmedSessionId,
          provider: prewarmedProvider ?? normalizedProvider,
          model: prewarmedModel,
          agentVersion: prewarmedVersion ?? null,
        },
      };
    }

    if (
      !sessionContext &&
      agentConfig?.prewarmOnStartup === true &&
      agentConfig?.disabled !== true
    ) {
      void ensurePrewarmPoolForAgent({
        agentManagementService,
        storageManager,
        agentId,
      }).catch(error => {
        console.warn(`⚠️ [SessionInit] Failed to seed prewarm pool for ${agentId}:`, error);
      });
    }

    let warmRecord: any = null;
    try {
      warmRecord = await warmSessionManager.reserveWarmSession(
        agentId,
        normalizedProvider,
        normalizedModel,
        providerSource,
        agentVersion,
        sessionContext
      );
    } catch {
      // Warm session reservation failed, will fall back to cold start
    }

    if (warmRecord) {
      if (warmRecord.agentVersion !== undefined) {
        agentVersion = warmRecord.agentVersion ?? null;
      }
      return {
        status: 200,
        body: {
          success: true,
          sessionId: warmRecord.sessionId,
          provider: warmRecord.lastProvider ?? normalizedProvider,
          model: warmRecord.lastModel ?? normalizedModel,
          agentVersion,
        },
      };
    }

    const sessionId = crypto.randomUUID();
    const sessionPath = storageManager.getFullFilePath(['agents', agentId, 'sessions', sessionId]);
    await fs.mkdir(sessionPath, { recursive: true });

    const conversationPath = path.join(sessionPath, 'conversation.jsonl');
    await fs.writeFile(conversationPath, '', 'utf-8');

    const toolIdsSnapshot = Array.isArray(agentConfig?.toolIds)
      ? Array.from(
          new Set([
            ...agentConfig.toolIds.filter(id => typeof id === 'string' && id.trim().length > 0),
            ...ALWAYS_ENABLED_TOOL_IDS,
          ])
        )
      : [...ALWAYS_ENABLED_TOOL_IDS];

    const sessionConfigPath = path.join(sessionPath, 'session-config.json');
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
      context: sessionContext,
      toolIds: toolIdsSnapshot,
    };

    await writeSessionConfigFile(sessionConfigPath, sessionConfig);

    return {
      status: 200,
      body: {
        success: true,
        sessionId,
        provider: normalizedProvider,
        model: normalizedModel,
      },
    };
  } catch (error) {
    console.error('❌ [SessionInit] Failed to initialize session:', error);
    return {
      status: 500,
      body: {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to initialize session',
      },
    };
  }
}
