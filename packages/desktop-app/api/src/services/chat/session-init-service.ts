import * as crypto from 'crypto';
import { promises as fs } from 'fs';
import * as fsSync from 'fs';
import * as path from 'path';

import { ALWAYS_ENABLED_TOOL_IDS, ROOT_AGENT_ID, type Provider } from '@aglit-ai/types';

import { AgentManagementService } from '../agent/agent-management-service';
import { DefaultAgentService } from '../agent/default-agent-service';
import { AgentLearningService } from '../agent/agent-learning-service';
import { FileStorageManager } from '../core/file-storage-manager';
import { WarmSessionManager } from '../core/warm-session-manager';
import { SystemSettingsService } from '../system-settings-service';
import {
  clearKnownAwaiting,
  ensurePrewarmPoolForAgent,
  getKnownAwaitingSessions,
  isChatPrewarmDisabled,
} from './prewarm-session-service';
import { PendingUserMessageService } from './pending-user-message-service';
import {
  readSessionConfig,
  updateSessionLearningState,
  updateSessionPendingLearningPayload,
  updateSessionPrewarmState,
} from './chat-history-service';
import { writeSessionConfigFile } from './session-config-utils';
import { perfLog } from '../../utils/perf-log';
import { getActiveProviderInvocations } from './chat-orchestrator-service';
import { waitForPrewarmAwaitingMessage } from './prewarm-awaiting-message';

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
  agentLearningService: AgentLearningService;
}

export interface InitSessionParams {
  agentId: string;
  provider?: string;
  model?: string;
  context?: string | null;
  userInitiated?: boolean;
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

const PREWARM_WAIT_FOR_READY_MS = Math.max(
  0,
  Number.parseInt(process.env.AGLIT_PREWARM_WAIT_FOR_READY_MS ?? '1500', 10) || 1_500
);
const PREWARM_WAIT_POLL_MS = Math.max(
  20,
  Number.parseInt(process.env.AGLIT_PREWARM_WAIT_POLL_MS ?? '100', 10) || 100
);

export async function initializeAgentSession(
  params: InitSessionParams,
  deps: InitSessionDeps
): Promise<InitSessionResult> {
  const initStart = performance.now();
  const { agentId, provider, model, context, userInitiated } = params;
  const {
    agentManagementService,
    systemSettingsService,
    storageManager,
    warmSessionManager,
    pendingUserMessageService,
    agentLearningService,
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
    const agentFetchStart = performance.now();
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
    perfLog(
      `[PERF] Session init agent+settings fetch: ${(performance.now() - agentFetchStart).toFixed(1)}ms`
    );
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
    const expectedAgentVersion = typeof agentVersion === 'number' ? agentVersion : null;

    let prewarmedSessionId: string | null = null;
    let prewarmedConfig: {
      providerSettings?: { chatProvider?: string; chatModel?: string | null };
      providerSource?: 'session' | 'agent' | 'system';
      agentVersion?: number | null;
    } | null = null;
    if (!sessionContext && !isChatPrewarmDisabled()) {
      const findPrewarmedSession = async (): Promise<{
        id: string | null;
        config: typeof prewarmedConfig | null;
        inFlight: { id: string; config: typeof prewarmedConfig; configPath: string } | null;
      }> => {
        const prewarmStart = performance.now();
        let resolvedId: string | null = null;
        let resolvedConfig: typeof prewarmedConfig | null = null;
        let inFlightCandidate: {
          id: string;
          updatedAt: number;
          config: any;
          configPath: string;
        } | null = null;
        const debugPrewarm = process.env.AGLIT_DEBUG_PREWARM === '1';
        const debugStats = {
          scanned: 0,
          missingConfig: 0,
          notHidden: 0,
          claimed: 0,
          notAwaiting: 0,
          inFlight: 0,
          noWaiter: 0,
          providerMismatch: 0,
          modelMismatch: 0,
          versionMismatch: 0,
          inactiveInvocation: 0,
          eligible: 0,
        };
        const activeSessionIds = new Set(
          getActiveProviderInvocations(true).map(invocation => invocation.sessionId)
        );

        const sessionsRoot = storageManager.getFullFilePath(['agents', agentId, 'sessions'], {
          ensureParent: false,
        });

        const knownAwaiting = getKnownAwaitingSessions(agentId);
        if (knownAwaiting.length > 0) {
          for (const candidateId of knownAwaiting) {
            const configPath = path.join(sessionsRoot, candidateId, 'session-config.json');
            try {
              const rawConfig = await fs.readFile(configPath, 'utf-8');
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
              if (parsed.hiddenUntilUserMessage !== true || parsed.prewarmClaimedAt) {
                clearKnownAwaiting(agentId, candidateId);
                continue;
              }
              const hasActiveInvocation = activeSessionIds.has(candidateId);
              const isReadyForClaim = parsed.awaitingUserMessage === true;
              if (!hasActiveInvocation && !isReadyForClaim) {
                clearKnownAwaiting(agentId, candidateId);
                await updateSessionPrewarmState(path.join(sessionsRoot, candidateId), {
                  hiddenUntilUserMessage: false,
                });
                continue;
              }
              const configProvider = normalizeProvider(parsed?.providerSettings?.chatProvider);
              const configModel = normalizeModel(parsed?.providerSettings?.chatModel ?? null);
              const configVersion =
                typeof parsed?.agentVersion === 'number' ? parsed.agentVersion : null;
              const providerMatches = configProvider === expectedProvider;
              const modelMatches = configModel === expectedModel;
              const versionMatches =
                expectedAgentVersion === null ? true : configVersion === expectedAgentVersion;
              if (!providerMatches || !modelMatches || !versionMatches) {
                clearKnownAwaiting(agentId, candidateId);
                continue;
              }
              if (hasActiveInvocation && !pendingUserMessageService.hasWaiter(candidateId)) {
                pendingUserMessageService.ensureWaiter(candidateId, 24 * 60 * 60 * 1000);
              }
              return { id: candidateId, config: parsed, inFlight: null };
            } catch {
              clearKnownAwaiting(agentId, candidateId);
              continue;
            }
          }
        }
        const readdirStart = performance.now();
        const entries = await fs.readdir(sessionsRoot, { withFileTypes: true });
        perfLog(
          `[PERF] Session init prewarm readdir: ${(performance.now() - readdirStart).toFixed(1)}ms (${entries.length} entries)`
        );

        // Step 1: Parallelize config file reads for all session directories
        const configReadStart = performance.now();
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
        perfLog(
          `[PERF] Session init prewarm config read: ${(performance.now() - configReadStart).toFixed(1)}ms`
        );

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

          const configProvider = normalizeProvider(config?.providerSettings?.chatProvider);
          const configModel = normalizeModel(config?.providerSettings?.chatModel ?? null);
          const configVersion =
            typeof config?.agentVersion === 'number' ? config.agentVersion : null;
          const providerMatches = configProvider === expectedProvider;
          const modelMatches = configModel === expectedModel;
          const versionMatches =
            expectedAgentVersion === null ? true : configVersion === expectedAgentVersion;
          if (!providerMatches || !modelMatches || !versionMatches) {
            const hasActiveInvocation = activeSessionIds.has(sessionId);
            if (!providerMatches) {
              debugStats.providerMismatch += 1;
            }
            if (!modelMatches) {
              debugStats.modelMismatch += 1;
            }
            if (!versionMatches) {
              debugStats.versionMismatch += 1;
            }
            if (!hasActiveInvocation) {
              await updateSessionPrewarmState(path.join(sessionsRoot, sessionId), {
                hiddenUntilUserMessage: false,
              });
            }
            continue;
          }

          const updatedAt = config?.updatedAt ? Date.parse(config.updatedAt) : NaN;
          const createdAt = config?.createdAt ? Date.parse(config.createdAt) : NaN;
          const timestamp = Number.isFinite(updatedAt)
            ? updatedAt
            : Number.isFinite(createdAt)
              ? createdAt
              : 0;
          const hasActiveInvocation = activeSessionIds.has(sessionId);
          const isReadyForClaim = config?.awaitingUserMessage === true;
          if (!hasActiveInvocation && !isReadyForClaim) {
            debugStats.inactiveInvocation += 1;
            await updateSessionPrewarmState(path.join(sessionsRoot, sessionId), {
              hiddenUntilUserMessage: false,
            });
            continue;
          }

          if (hasActiveInvocation) {
            if (!pendingUserMessageService.hasWaiter(sessionId)) {
              debugStats.noWaiter += 1;
              pendingUserMessageService.ensureWaiter(sessionId, 24 * 60 * 60 * 1000);
            }
          }

          debugStats.eligible += 1;

          if (!isReadyForClaim) {
            debugStats.notAwaiting += 1;
            if (!inFlightCandidate || timestamp > inFlightCandidate.updatedAt) {
              inFlightCandidate = {
                id: sessionId,
                updatedAt: timestamp,
                config,
                configPath: path.join(sessionsRoot, sessionId, 'session-config.json'),
              };
              debugStats.inFlight += 1;
            }
            continue;
          }

          if (!bestCandidate || timestamp > bestCandidate.updatedAt) {
            bestCandidate = { id: sessionId, updatedAt: timestamp, config };
          }
        }

        const selectedCandidate = bestCandidate;
        if (selectedCandidate) {
          resolvedId = selectedCandidate.id;
          resolvedConfig = selectedCandidate.config;
        }
        if (debugPrewarm && !selectedCandidate) {
          console.log('[Prewarm][Debug] No prewarmed session found', {
            agentId,
            expectedProvider,
            expectedModel,
            ...debugStats,
          });
        } else if (debugPrewarm && selectedCandidate) {
          console.log('[Prewarm][Debug] Selected prewarmed session', {
            agentId,
            sessionId: selectedCandidate.id,
            expectedProvider,
            expectedModel,
            awaitingUserMessage: selectedCandidate.config?.awaitingUserMessage ?? null,
          });
        }

        if (!selectedCandidate) {
          perfLog(
            `[PERF] Session init prewarm miss: scanned=${debugStats.scanned} missingConfig=${debugStats.missingConfig} notHidden=${debugStats.notHidden} claimed=${debugStats.claimed} notAwaiting=${debugStats.notAwaiting} inFlight=${debugStats.inFlight} inactiveInvocation=${debugStats.inactiveInvocation} noWaiter=${debugStats.noWaiter} providerMismatch=${debugStats.providerMismatch} modelMismatch=${debugStats.modelMismatch} versionMismatch=${debugStats.versionMismatch}`
          );
        }
        perfLog(
          `[PERF] Session init prewarm scan total: ${(performance.now() - prewarmStart).toFixed(1)}ms`
        );
        return {
          id: resolvedId,
          config: resolvedConfig,
          inFlight: inFlightCandidate
            ? {
                id: inFlightCandidate.id,
                config: inFlightCandidate.config,
                configPath: inFlightCandidate.configPath,
              }
            : null,
        };
      };

      try {
        const initial = await findPrewarmedSession();
        prewarmedSessionId = initial.id;
        prewarmedConfig = initial.config;
        const inFlightCandidate = initial.inFlight;
        if (!prewarmedSessionId && inFlightCandidate && PREWARM_WAIT_FOR_READY_MS > 0) {
          try {
            const waitResult = await waitForPrewarmAwaitingMessage(inFlightCandidate.configPath, {
              timeoutMs: PREWARM_WAIT_FOR_READY_MS,
              pollMs: PREWARM_WAIT_POLL_MS,
            });
            if (waitResult.status === 'ready') {
              prewarmedSessionId = inFlightCandidate.id;
              prewarmedConfig = inFlightCandidate.config;
              console.log(
                `✅ [SessionInit] Used in-flight prewarm session ${prewarmedSessionId} after waiting ${PREWARM_WAIT_FOR_READY_MS}ms`
              );
            } else if (waitResult.status === 'claimed') {
              console.warn(
                `⚠️ [SessionInit] In-flight prewarm session ${inFlightCandidate.id} was claimed before ready`
              );
            }
          } catch (error) {
            console.warn(
              `⚠️ [SessionInit] Failed while waiting for in-flight prewarm session ${inFlightCandidate.id}:`,
              error
            );
          }
        }
        if (!prewarmedSessionId && inFlightCandidate) {
          prewarmedSessionId = inFlightCandidate.id;
          prewarmedConfig = inFlightCandidate.config;
          console.warn(
            `⚠️ [SessionInit] Using in-flight prewarm session ${prewarmedSessionId} before waiter ready`
          );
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
        providerOverride: prewarmedProvider ?? normalizedProvider ?? null,
        modelOverride: prewarmedModel ?? null,
        urgent: true,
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
        if (userInitiated === true) {
          await updateSessionLearningState(sessionPath, { userInitiated: true });
          const learningConfig = readSessionConfig(sessionPath);
          const pendingLearning = learningConfig?.pendingLearningPayload;
          if (
            pendingLearning &&
            !learningConfig?.learningQueuedAt &&
            learningConfig?.hiddenUntilUserMessage !== true
          ) {
            try {
              await agentLearningService.recordFinalizedSession({
                agentId,
                sessionId: prewarmedSessionId,
                summary: pendingLearning.summary,
                finalMessage: pendingLearning.finalMessage,
                feedback: pendingLearning.feedback,
                overallScore: pendingLearning.overallScore,
                subscores: pendingLearning.subscores,
                followUpSuggestions: pendingLearning.followUpSuggestions,
                bugs: pendingLearning.bugs,
                suggestedExamplePhrases: pendingLearning.suggestedExamplePhrases,
                suggestedIntroductionPhrase: pendingLearning.suggestedIntroductionPhrase,
              });
              await updateSessionLearningState(sessionPath, {
                learningQueuedAt: new Date().toISOString(),
              });
              await updateSessionPendingLearningPayload(sessionPath, null);
            } catch (error) {
              console.warn(
                `⚠️ [SessionInit] Failed to enqueue pending learning for ${prewarmedSessionId}:`,
                error
              );
            }
          }
        }
        clearKnownAwaiting(agentId, prewarmedSessionId);
      } catch (error) {
        console.warn(
          `⚠️ [SessionInit] Failed to mark prewarm session claimed (${prewarmedSessionId}):`,
          error
        );
      }
      perfLog(
        `[PERF] Session init total (prewarm): ${(performance.now() - initStart).toFixed(1)}ms`
      );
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
      !isChatPrewarmDisabled() &&
      resolvedAgentConfig?.disabled !== true &&
      (resolvedAgentConfig?.prewarmOnStartup === true || agentId === ROOT_AGENT_ID)
    ) {
      void ensurePrewarmPoolForAgent({
        agentManagementService,
        storageManager,
        agentId,
        providerOverride: normalizedProvider ?? null,
        modelOverride: normalizedModel ?? null,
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
      perfLog(`[PERF] Session init total (warm): ${(performance.now() - initStart).toFixed(1)}ms`);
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
      userInitiated: userInitiated === true,
      toolIds: toolIdsSnapshot,
    };

    await writeSessionConfigFile(sessionConfigPath, sessionConfig);

    perfLog(`[PERF] Session init total (cold): ${(performance.now() - initStart).toFixed(1)}ms`);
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
    perfLog(`[PERF] Session init total (error): ${(performance.now() - initStart).toFixed(1)}ms`);
    return {
      status: 500,
      body: {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to initialize session',
      },
    };
  }
}
