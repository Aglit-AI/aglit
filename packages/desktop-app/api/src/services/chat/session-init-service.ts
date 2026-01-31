import * as crypto from 'crypto';
import { promises as fs } from 'fs';
import * as fsSync from 'fs';
import * as path from 'path';

import { ALWAYS_ENABLED_TOOL_IDS, ROOT_AGENT_ID, type Provider } from '@aglit-ai/types';

import { AgentManagementService } from '../agent/agent-management-service';
import { DefaultAgentService } from '../agent/default-agent-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { WarmSessionManager } from '../core/warm-session-manager';
import { SystemSettingsService } from '../system-settings-service';
import { ensurePrewarmPoolForAgent } from './prewarm-session-service';
import { PendingUserMessageService } from './pending-user-message-service';
import { updateSessionPrewarmState } from './chat-history-service';
import { writeSessionConfigFile } from './session-config-utils';

/**
 * In-memory cache for prewarmed session configs to reduce disk I/O latency.
 * Key: sessionId, Value: { config, mtime, path }
 */
interface CachedSessionConfig {
  config: {
    awaitingUserMessage?: boolean;
    hiddenUntilUserMessage?: boolean;
    prewarmClaimedAt?: string | null;
    updatedAt?: string;
    createdAt?: string;
    providerSettings?: { chatProvider?: string; chatModel?: string | null };
    providerSource?: 'session' | 'agent' | 'system';
    agentVersion?: number | null;
  };
  mtime: number;
  path: string;
}

const prewarmSessionCache = new Map<string, CachedSessionConfig>();

/**
 * Clear the in-memory cache for a specific session or all sessions.
 * Call this when sessions are created, deleted, or modified to ensure
 * cache consistency.
 */
export function clearPrewarmSessionCache(sessionId?: string): void {
  if (sessionId) {
    prewarmSessionCache.delete(sessionId);
  } else {
    prewarmSessionCache.clear();
  }
}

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

const normalizeModel = (value?: string | null): string | null => {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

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
        console.warn(`[SessionInit] Failed to resolve agent for ${agentId}:`, err);
        if (agentId === ROOT_AGENT_ID) {
          return DefaultAgentService.getAgentById(ROOT_AGENT_ID);
        }
        return null;
      }),
      systemSettingsService.getSettings().catch(() => null),
    ]);
    const resolvedAgentConfig =
      agentConfig ??
      (agentId === ROOT_AGENT_ID ? DefaultAgentService.getAgentById(ROOT_AGENT_ID) : null);
    let agentVersion: number | null = resolvedAgentConfig?.version ?? null;

    let normalizedProvider: Provider;
    let providerSource: 'session' | 'agent' | 'system';
    if (provider) {
      normalizedProvider = normalizeProvider(provider) as Provider;
      providerSource = 'session';
    } else if (resolvedAgentConfig?.providerSettings?.chatProvider) {
      normalizedProvider = normalizeProvider(
        resolvedAgentConfig.providerSettings.chatProvider
      ) as Provider;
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
    } else if (resolvedAgentConfig?.providerSettings?.chatModel) {
      normalizedModel = resolvedAgentConfig.providerSettings.chatModel;
    } else {
      normalizedModel = systemSettings?.providerSettings?.chatModel ?? null;
    }

    const expectedProvider = normalizedProvider;
    const expectedModel = normalizeModel(normalizedModel);

    let prewarmedSessionId: string | null = null;
    let prewarmedConfig: {
      providerSettings?: { chatProvider?: string; chatModel?: string | null };
      providerSource?: 'session' | 'agent' | 'system';
      agentVersion?: number | null;
    } | null = null;
    if (!sessionContext) {
      const findPrewarmedSession = async (): Promise<{
        id: string | null;
        config: typeof prewarmedConfig | null;
      }> => {
        let resolvedId: string | null = null;
        let resolvedConfig: typeof prewarmedConfig | null = null;
        const debugPrewarm = process.env.AGLIT_DEBUG_PREWARM === '1';
        const debugStats = {
          scanned: 0,
          missingConfig: 0,
          notHidden: 0,
          claimed: 0,
          notAwaiting: 0,
          noWaiter: 0,
          providerMismatch: 0,
          modelMismatch: 0,
          eligible: 0,
        };

        const sessionsRoot = storageManager.getFullFilePath(['agents', agentId, 'sessions'], {
          ensureParent: false,
        });
        const entries = await fs.readdir(sessionsRoot, { withFileTypes: true });

        // Step 1: Parallelize config file reads for all session directories
        const configReadTasks = entries
          .filter(entry => entry.isDirectory())
          .map(async entry => {
            const configPath = path.join(sessionsRoot, entry.name, 'session-config.json');
            if (!fsSync.existsSync(configPath)) {
              return null;
            }

            // Check cache first
            const cached = prewarmSessionCache.get(entry.name);
            if (cached) {
              try {
                const stats = await fs.stat(cached.path);
                const currentMtime = stats.mtimeMs;
                // Use cached config if file hasn't changed
                if (currentMtime === cached.mtime) {
                  return { sessionId: entry.name, config: cached.config, mtime: currentMtime };
                }
              } catch {
                // Cache miss or stat failed, fall through to read from disk
              }
            }

            // Read from disk and update cache
            try {
              const [rawConfig, stats] = await Promise.all([
                fs.readFile(configPath, 'utf-8'),
                fs.stat(configPath),
              ]);
              const parsed = JSON.parse(rawConfig) as {
                awaitingUserMessage?: boolean;
                hiddenUntilUserMessage?: boolean;
                prewarmClaimedAt?: string | null;
                updatedAt?: string;
                createdAt?: string;
                providerSettings?: { chatProvider?: string; chatModel?: string | null };
                providerSource?: 'session' | 'agent' | 'system';
                agentVersion?: number | null;
              };

              const mtime = stats.mtimeMs;
              // Update cache
              prewarmSessionCache.set(entry.name, {
                config: parsed,
                mtime,
                path: configPath,
              });

              return { sessionId: entry.name, config: parsed, mtime };
            } catch {
              return null;
            }
          });

        const configResults = await Promise.all(configReadTasks);

        // Step 2: Filter in-memory for eligible prewarmed sessions
        let bestCandidate: { id: string; updatedAt: number; config: any } | null = null;

        for (const result of configResults) {
          if (!result) {
            debugStats.missingConfig += 1;
            continue;
          }

          const { sessionId, config } = result;
          debugStats.scanned += 1;

          // Session must be hidden until user message and not already claimed
          if (!config?.hiddenUntilUserMessage || config?.prewarmClaimedAt) {
            if (!config?.hiddenUntilUserMessage) {
              debugStats.notHidden += 1;
            } else {
              debugStats.claimed += 1;
            }
            continue;
          }

          // Session must be FULLY prewarmed: finalized and waiting for user message
          // awaitingUserMessage is set when finalize completes with waitForFollowUp
          if (!config?.awaitingUserMessage) {
            debugStats.notAwaiting += 1;
            continue;
          }

          const hasWaiter = pendingUserMessageService.hasWaiter(sessionId);
          if (!hasWaiter) {
            debugStats.noWaiter += 1;
            continue;
          }

          const configProvider = normalizeProvider(config?.providerSettings?.chatProvider);
          const configModel = normalizeModel(config?.providerSettings?.chatModel ?? null);
          if (configProvider !== expectedProvider) {
            debugStats.providerMismatch += 1;
            continue;
          }
          if (configModel !== expectedModel) {
            debugStats.modelMismatch += 1;
            continue;
          }
          debugStats.eligible += 1;

          const updatedAt = config?.updatedAt ? Date.parse(config.updatedAt) : NaN;
          const createdAt = config?.createdAt ? Date.parse(config.createdAt) : NaN;
          const timestamp = Number.isFinite(updatedAt)
            ? updatedAt
            : Number.isFinite(createdAt)
              ? createdAt
              : 0;

          if (!bestCandidate || timestamp > bestCandidate.updatedAt) {
            bestCandidate = { id: sessionId, updatedAt: timestamp, config };
          }
        }

        if (bestCandidate) {
          resolvedId = bestCandidate.id;
          resolvedConfig = bestCandidate.config;
        }
        if (debugPrewarm && !bestCandidate) {
          console.log('[Prewarm][Debug] No prewarmed session found', {
            agentId,
            expectedProvider,
            expectedModel,
            ...debugStats,
          });
        } else if (debugPrewarm && bestCandidate) {
          console.log('[Prewarm][Debug] Selected prewarmed session', {
            agentId,
            sessionId: bestCandidate.id,
            expectedProvider,
            expectedModel,
          });
        }

        return { id: resolvedId, config: resolvedConfig };
      };

      try {
        const initial = await findPrewarmedSession();
        prewarmedSessionId = initial.id;
        prewarmedConfig = initial.config;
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
          hiddenUntilUserMessage: false,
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
          prewarmed: true,
        },
      };
    }

    if (
      !sessionContext &&
      resolvedAgentConfig?.prewarmOnStartup === true &&
      resolvedAgentConfig?.disabled !== true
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

    const toolIdsSnapshot = Array.isArray(resolvedAgentConfig?.toolIds)
      ? Array.from(
          new Set([
            ...resolvedAgentConfig.toolIds.filter(
              id => typeof id === 'string' && id.trim().length > 0
            ),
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
