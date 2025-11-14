import * as crypto from 'crypto';
import { Request, Response } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { AgentConfig, SessionQueuedMessage } from '@aglit-ai/types';

import { LiveStreamChannelRegistry } from '../../live-stream/channels/live-stream-channel-registry';
import { LiveStreamEventStore } from '../../live-stream/live-stream-event-store';
import { LiveStreamInteractivityService } from '../../live-stream/live-stream-interactivity-service';
import { LiveStreamStateService } from '../../live-stream/live-stream-state-service';
import {
  CodexMcpToolStartInfo,
  CodexToolExecutionState,
  computeArgumentsHash,
  createCodexDiagnosticFilter,
  extractFinalCodexMessage,
  stripAnsi,
} from '../../provider/adapters/codex-adapter';
import { ChatContextBuilder } from '../../session/chat-context-builder';
import { handleReconnection } from './handlers/reconnect-handler';
import { FrameThrottleState } from './utils/stream-throttle';
import {
  isAppToolEvent,
  isBrowserToolEvent,
  isDesktopToolEvent,
  resolveToolIdentifier,
} from './utils/tool-event-utils';

import { PathManager } from '../../../utils/path-manager';
import { appendSessionContext, readSessionConfig } from '../../../utils/session-config-utils';
import { buildSystemPromptWithAssets } from '../../agent/agent-asset-utils';
import { AgentManagementService } from '../../agent/agent-management-service';
import { ToolApprovalService } from '../../agent/tool-approval-service';
import { ApiKeyService } from '../../auth/api-key-service';
import { BrowserService } from '../../core/browser-service';
import { DesktopCapturerService } from '../../core/desktop-capturer-service';
import { FileStorageManager } from '../../core/file-storage-manager';
import { SessionQueueService } from '../../session/session-queue-service';
import { TerminalService } from '../../core/terminal-service';
import { SessionReplayService } from '../../live-stream/session-replay-service';
import {
  broadcastToSubscribers,
  getActiveProviderInvocations,
  getProviderInvocationEntry,
  ProviderInvocationHandle,
  registerProviderInvocation,
  SessionOrchestratorService,
  unregisterProviderInvocation,
} from '../../session/session-orchestrator-service';
import { DesktopService } from '../../core/desktop-service';
import { emitEventToSession } from '../../provider/provider-invocation-service';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? console.log.bind(console)
  : () => undefined;

const DEFAULT_TOOL_RESPONSE_LIMIT_BYTES = 2048;
const TOOL_RESPONSE_BYTE_LIMIT = (() => {
  const raw = parseInt(process.env.AGLIT_TOOL_RESPONSE_LIMIT ?? '', 10);
  if (Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return DEFAULT_TOOL_RESPONSE_LIMIT_BYTES;
})();

export interface ExecuteInvocationHandlerDependencies {
  agentManagementService: AgentManagementService;
  sessionOrchestratorService: SessionOrchestratorService;
  storageManager: FileStorageManager;
  toolApprovalService: ToolApprovalService;
  toolsProviderService: any;
  liveStreamInteractivityService: LiveStreamInteractivityService;
  liveStreamChannelRegistry: LiveStreamChannelRegistry;
  sessionReplayService: SessionReplayService;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  terminalService?: TerminalService;
  desktopCapturerService?: DesktopCapturerService;
  apiKeyService: ApiKeyService;
  liveStreamStateService: LiveStreamStateService;
  liveStreamEventStore: LiveStreamEventStore;
  sessionQueueService: SessionQueueService;
}

export const createExecuteInvocationHandler = (deps: ExecuteInvocationHandlerDependencies) => {
  const {
    agentManagementService,
    sessionOrchestratorService,
    storageManager,
    toolApprovalService,
    toolsProviderService,
    liveStreamInteractivityService,
    liveStreamChannelRegistry,
    sessionReplayService,
    browserService,
    desktopService,
    terminalService,
    desktopCapturerService,
    apiKeyService,
    liveStreamStateService,
    liveStreamEventStore,
    sessionQueueService,
  } = deps;
  const chatContextBuilder = new ChatContextBuilder(toolsProviderService);

  /**
   * Normalize provider names from UI/user settings to backend provider identifiers
   * Maps: 'anthropic' -> 'claude', 'openai' -> 'codex'
   */
  const normalizeProvider = (provider: string | undefined): 'claude' | 'codex' | undefined => {
    if (!provider) return undefined;
    const normalized = provider.toLowerCase();
    if (normalized === 'anthropic') return 'claude';
    if (normalized === 'openai') return 'codex';
    if (normalized === 'claude' || normalized === 'codex') return normalized as 'claude' | 'codex';
    return undefined; // Unknown provider
  };

  const queueProcessingSessions = new Set<string>();

  const broadcastQueueState = async (agentId: string, sessionId: string) => {
    try {
      const items = await sessionQueueService.list(agentId, sessionId);
      emitEventToSession(sessionId, {
        type: 'queued_messages_updated',
        data: {
          pendingCount: items.filter(item => item.status === 'pending').length,
          items,
        },
      });
    } catch (error) {
      console.warn('⚠️ [ProviderInvocationRouter] Failed to broadcast queue state:', error);
    }
  };

  const maybeProcessQueuedMessages = async (
    agentId: string,
    sessionId: string,
    reason: string = 'unknown'
  ): Promise<void> => {
    if (!agentId || !sessionId) {
      return;
    }

    const queueKey = `${agentId}:${sessionId}`;
    if (queueProcessingSessions.has(queueKey)) {
      return;
    }

    const pendingApprovals = toolApprovalService.listPendingApprovalsForSession(sessionId);
    if (pendingApprovals.length > 0) {
      return;
    }

    const activeInvocation = getActiveProviderInvocations().find(
      entry => entry.sessionId === sessionId && entry.status === 'active'
    );

    if (activeInvocation) {
      return;
    }

    const claimed = await sessionQueueService.claimNextPending(agentId, sessionId);
    if (!claimed) {
      return;
    }

    queueProcessingSessions.add(queueKey);
    await broadcastQueueState(agentId, sessionId);

    const fetchImpl: ((input: string, init?: any) => Promise<any>) | undefined = (globalThis as any)
      ?.fetch;

    if (!fetchImpl) {
      console.warn('⚠️ [SessionQueue] Fetch API unavailable; queued message cannot be processed');
      await sessionQueueService.markPending(agentId, sessionId, claimed.id);
      queueProcessingSessions.delete(queueKey);
      await broadcastQueueState(agentId, sessionId);
      return;
    }

    try {
      const sessionPath = path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId,
        'sessions',
        sessionId
      );
      const sessionConfig = readSessionConfig(sessionPath);
      const agentConfig = await agentManagementService.getAgent(agentId).catch(() => null);

      const providerFromConfig =
        normalizeProvider(
          typeof sessionConfig?.provider === 'string'
            ? sessionConfig.provider
            : agentConfig?.provider
        ) ?? 'claude';

      const modelFromConfig =
        typeof sessionConfig?.model === 'string' && sessionConfig.model.trim().length > 0
          ? sessionConfig.model.trim()
          : typeof agentConfig?.model === 'string' && agentConfig.model.trim().length > 0
            ? agentConfig.model.trim()
            : undefined;

      const internalPort = process.env.SERVER_PORT || process.env.PORT || '49117';
      const queueResponse = await fetchImpl(
        `http://127.0.0.1:${internalPort}/provider-invocations/${encodeURIComponent(agentId)}/stream`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          body: JSON.stringify({
            provider: providerFromConfig,
            query: claimed.content,
            sessionId,
            model: modelFromConfig ?? null,
            suppressUserMessageLog: false,
            recordUserMessage: true,
            queuedMessageId: claimed.id,
          }),
        }
      );

      if (!queueResponse.ok || !queueResponse.body) {
        throw new Error(`Queue invocation failed with status ${queueResponse.status}`);
      }

      const reader = queueResponse.body.getReader();
      while (true) {
        const { done } = await reader.read();
        if (done) {
          break;
        }
      }

      await sessionQueueService.markCompleted(agentId, sessionId, claimed.id);
    } catch (error) {
      console.error('❌ [SessionQueue] Failed to process queued message:', error);
      await sessionQueueService.markPending(agentId, sessionId, claimed.id);
    } finally {
      queueProcessingSessions.delete(queueKey);
      await broadcastQueueState(agentId, sessionId);
      setImmediate(() => {
        void maybeProcessQueuedMessages(agentId, sessionId, 'follow-up');
      });
    }
  };

  const executeInvocationHandler = async (req: Request, res: Response) => {
    verboseLog('🎯 [ProviderInvocationRouter] executeInvocationHandler (streaming) called');
    verboseLog('🎯 [ProviderInvocationRouter] Request params:', req.params);
    verboseLog('🎯 [ProviderInvocationRouter] Request body:', req.body);

    let queuedMessageFinalized = false;
    let finalizeQueuedMessage: (status: 'completed' | 'failed') => Promise<void> = async () => {};

    try {
      const providerDebug = process.env.AGLIT_PROVIDER_DEBUG === '1';
      const { agentId } = req.params;
      const {
        provider: rawProvider,
        query,
        sessionId,
        model,
        streamId,
        suppressUserMessageLog,
        reconnect,
      } = req.body;

      const queuedMessageId =
        typeof req.body?.queuedMessageId === 'string' && req.body.queuedMessageId.trim().length > 0
          ? req.body.queuedMessageId.trim()
          : undefined;

      // Normalize provider name (e.g., 'anthropic' -> 'claude')
      const provider = normalizeProvider(rawProvider);
      if (rawProvider && provider && rawProvider !== provider) {
        verboseLog(
          `🔄 [ProviderInvocationRouter] Normalized provider '${rawProvider}' -> '${provider}'`
        );
      }
      const enableBrowserStreamFlag = Boolean(
        typeof req.body?.enableBrowserStream === 'boolean'
          ? req.body.enableBrowserStream
          : req.body?.enableBrowserStreaming
      );
      const enableAppStreamFlag = Boolean(
        typeof req.body?.enableAppStream === 'boolean'
          ? req.body.enableAppStream
          : typeof req.body?.enableDesktopStream === 'boolean'
            ? req.body.enableDesktopStream
            : typeof req.body?.enableAppStreaming === 'boolean'
              ? req.body.enableAppStreaming
              : req.body?.enableDesktopStreaming
      );

      // Check for API key if x-api-key header is present (for remote access)
      const apiKey = req.headers['x-api-key'] as string;
      if (apiKey) {
        verboseLog('🔐 [ProviderInvocationRouter] API key provided, validating...');
        const isValid = await apiKeyService.validateApiKey(agentId, apiKey);
        if (!isValid) {
          verboseLog('❌ [ProviderInvocationRouter] Invalid API key');
          res.write(`data: ${JSON.stringify({ type: 'error', error: 'Invalid API key' })}\n\n`);
          res.end();
          return;
        }
        verboseLog('✅ [ProviderInvocationRouter] API key validated');
      }

      // Allow reconnection without query - just subscribe to existing streams
      if (reconnect && sessionId) {
        const handled = await handleReconnection({
          req,
          res,
          sessionId,
          agentId,
        });
        if (handled) {
          return;
        }
      } else if (!provider || !query) {
        verboseLog('❌ [ProviderInvocationRouter] Missing or invalid provider, or missing query');
        verboseLog('   Raw provider:', rawProvider);
        // Send error as SSE event
        res.write(
          `data: ${JSON.stringify({ type: 'error', error: 'Valid provider (claude/anthropic or codex/openai) and query are required' })}\n\n`
        );
        res.end();
        return;
      }

      // Log streamId if provided (used for process tracking and cancellation)
      if (streamId) {
        verboseLog('📡 [ProviderInvocationRouter] Stream ID for process tracking:', streamId);
      }

      if (suppressUserMessageLog) {
        verboseLog(
          '🔇 [ProviderInvocationRouter] Suppressing user message logging to conversation.jsonl'
        );
      }

      // Use provided sessionId or generate one
      const actualSessionId = sessionId || crypto.randomUUID();

      verboseLog('🚀 [ProviderInvocationRouter] Executing one-shot for agent:', agentId);
      verboseLog('🚀 [ProviderInvocationRouter] Provider (requested):', provider);
      if (model) {
        verboseLog('🚀 [ProviderInvocationRouter] Model (requested):', model);
      }
      verboseLog('🚀 [ProviderInvocationRouter] Session ID:', actualSessionId);
      verboseLog('🚀 [ProviderInvocationRouter] Query:', query);

      finalizeQueuedMessage = async (status: 'completed' | 'failed') => {
        if (!queuedMessageId || queuedMessageFinalized) {
          return;
        }
        queuedMessageFinalized = true;
        try {
          if (status === 'completed') {
            await sessionQueueService.markCompleted(agentId, actualSessionId, queuedMessageId);
          } else {
            await sessionQueueService.markPending(agentId, actualSessionId, queuedMessageId);
          }
        } catch (error) {
          console.warn('⚠️ [ProviderInvocationRouter] Failed to finalize queued message:', error);
        } finally {
          await broadcastQueueState(agentId, actualSessionId);
          setImmediate(() => {
            void maybeProcessQueuedMessages(agentId, actualSessionId, 'finalize');
          });
        }
      };

      const originalQuery: string = query;

      let agentConfig: AgentConfig | undefined;
      try {
        const fetched = await agentManagementService.getAgent(agentId);
        agentConfig = fetched ?? undefined;
      } catch (agentLookupError) {
        console.warn(
          '⚠️ [ProviderInvocationRouter] Unable to fetch agent config for system prompt:',
          agentLookupError
        );
      }

      // Provider/Model Precedence:
      // When explicitly provided via CLI/API request, those take precedence over agent config.
      // This allows users to override agent defaults when needed (e.g., testing with different providers).
      // Agent config serves as a fallback only when no explicit provider/model is specified.
      const agentProvider = agentConfig?.provider as 'claude' | 'codex' | undefined;
      const agentModel = agentConfig?.model;

      // CLI/API provider argument takes precedence over agent configuration
      const effectiveProviderForAgent = provider || agentProvider || 'claude';
      const effectiveModelForAgent = model || agentModel;

      if (agentProvider && agentProvider !== provider) {
        verboseLog(
          `🔄 [ProviderInvocationRouter] Agent ${agentId} configured to use provider: ${agentProvider}, but using requested provider: ${provider} (CLI/API takes precedence)`
        );
      }
      if (agentModel && model && agentModel !== model) {
        verboseLog(
          `🔄 [ProviderInvocationRouter] Agent ${agentId} configured to use model: ${agentModel}, but using requested model: ${model} (CLI/API takes precedence)`
        );
      }

      const toolCatalogSection = await chatContextBuilder.buildToolCatalogSection(agentConfig);

      let systemPromptForSession = agentConfig
        ? buildSystemPromptWithAssets(agentConfig)
        : undefined;
      systemPromptForSession = chatContextBuilder.appendToolCatalog(
        systemPromptForSession,
        toolCatalogSection
      );
      const agentVersion = agentConfig?.version ?? null;

      // Execute CLI with streaming output
      await new Promise<void>(resolve => {
        const { spawn } = require('child_process');
        const nodeExecutable = PathManager.getNodeExecutablePath();
        const fs = require('fs');

        // Use StorageManager to get the correct session path
        const sessionPath = storageManager.getFullFilePath([
          'agents',
          agentId,
          'sessions',
          actualSessionId,
        ]);
        const sessionDirectoryAlreadyExisted = fs.existsSync(sessionPath);

        if (!sessionDirectoryAlreadyExisted) {
          fs.mkdirSync(sessionPath, { recursive: true });
        }

        let pendingSystemMessage: string | null = null;

        const sessionConfigPath = path.join(sessionPath, 'session-config.json');
        type SessionConfig = {
          provider: 'claude' | 'codex';
          model?: string | null;
          agentVersion?: number | null;
          createdAt: string;
          updatedAt: string;
          context?: string | null;
        };

        const normalizeModel = (value: unknown): string | undefined => {
          if (typeof value !== 'string') {
            return undefined;
          }
          const trimmed = value.trim();
          return trimmed.length > 0 ? trimmed : undefined;
        };

        const requestedModel = normalizeModel(effectiveModelForAgent);

        let effectiveProvider = effectiveProviderForAgent as 'claude' | 'codex';
        let effectiveModel = requestedModel;

        let sessionContextValue: string | null = null;

        const persistSessionConfig = (config: SessionConfig) => {
          const payload: SessionConfig = {
            ...config,
            context: config.context !== undefined ? config.context : (sessionContextValue ?? null),
            updatedAt: new Date().toISOString(),
          };
          fs.writeFileSync(sessionConfigPath, JSON.stringify(payload, null, 2), 'utf-8');
          return payload;
        };

        let sessionConfig: SessionConfig | null = null;

        if (fs.existsSync(sessionConfigPath)) {
          try {
            const rawConfig = fs.readFileSync(sessionConfigPath, 'utf-8');
            const parsed = JSON.parse(rawConfig) as Partial<SessionConfig>;

            if (typeof parsed.context === 'string') {
              sessionContextValue = parsed.context;
            } else if (parsed.context === null) {
              sessionContextValue = null;
            }

            let storedProvider: 'claude' | 'codex' | undefined;
            if (parsed.provider && ['claude', 'codex'].includes(parsed.provider)) {
              storedProvider = parsed.provider as 'claude' | 'codex';
            }

            const desiredProvider = effectiveProvider;
            if (!storedProvider) {
              storedProvider = desiredProvider;
            } else if (storedProvider !== desiredProvider) {
              verboseLog(
                `ℹ️ [ProviderInvocationRouter] Updating session provider from ${storedProvider} to ${desiredProvider}`
              );
              storedProvider = desiredProvider;
            }

            effectiveProvider = storedProvider;
            parsed.provider = storedProvider;

            if (typeof parsed.model === 'string' && parsed.model.trim().length > 0) {
              effectiveModel = parsed.model.trim();
            } else if (effectiveModel) {
              parsed.model = effectiveModel;
            }

            const createdAt =
              typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString();

            sessionConfig = persistSessionConfig({
              provider: effectiveProvider,
              model: parsed.model ?? null,
              agentVersion,
              createdAt,
              updatedAt: createdAt,
              context: sessionContextValue ?? null,
            });
          } catch (configError) {
            console.warn(
              '⚠️ [ProviderInvocationRouter] Failed to read session-config.json, regenerating:',
              configError
            );
            const createdAt = new Date().toISOString();
            sessionContextValue = sessionContextValue ?? null;
            sessionConfig = persistSessionConfig({
              provider: effectiveProvider,
              model: effectiveModel ?? null,
              agentVersion,
              createdAt,
              updatedAt: createdAt,
              context: sessionContextValue,
            });
          }
        } else {
          const createdAt = new Date().toISOString();
          sessionContextValue = sessionContextValue ?? null;
          sessionConfig = persistSessionConfig({
            provider: effectiveProvider,
            model: effectiveModel ?? null,
            agentVersion,
            createdAt,
            updatedAt: createdAt,
            context: sessionContextValue,
          });
        }

        const sessionContextForPrompt =
          typeof sessionContextValue === 'string' ? sessionContextValue.trim() : null;
        systemPromptForSession = appendSessionContext(
          systemPromptForSession,
          sessionContextForPrompt
        );

        if (effectiveModel && effectiveModel !== requestedModel) {
          verboseLog(
            `ℹ️ [ProviderInvocationRouter] Enforcing existing session model ${effectiveModel}${requestedModel ? ` (requested ${requestedModel})` : ''}`
          );
        }

        verboseLog('🚀 [ProviderInvocationRouter] Provider (effective):', effectiveProvider);
        if (effectiveModel) {
          verboseLog('🚀 [ProviderInvocationRouter] Model (effective):', effectiveModel);
        }

        const conversationLogPath = path.join(sessionPath, 'conversation.jsonl');
        let hasConversationHistory = false;

        if (sessionDirectoryAlreadyExisted) {
          try {
            if (fs.existsSync(conversationLogPath)) {
              const conversationStat = fs.statSync(conversationLogPath);
              hasConversationHistory = conversationStat.size > 0;
            }
          } catch (conversationStatError) {
            console.warn(
              '⚠️ [ProviderInvocationRouter] Failed to inspect existing conversation log:',
              conversationStatError
            );
          }
        }

        // Build conversation history prefill for both Claude and Codex
        const buildConversationPrefill = (providerName: string): string | null => {
          const TOOL_RESPONSE_PREVIEW_LIMIT = 500;
          try {
            const fsSync = require('fs');

            if (!fsSync.existsSync(conversationLogPath)) {
              return null;
            }

            const raw = fsSync.readFileSync(conversationLogPath, 'utf-8').trim();
            if (!raw) {
              return null;
            }

            const lines = raw.split(/\r?\n/);
            const transcriptParts: string[] = [];

            for (const line of lines) {
              if (!line.trim()) {
                continue;
              }

              try {
                const entry = JSON.parse(line);
                if (!entry || typeof entry !== 'object') {
                  continue;
                }

                const role = typeof entry.role === 'string' ? entry.role.toLowerCase() : '';
                const isToolEntry = role === 'tool';
                const roleLabel =
                  role === 'assistant'
                    ? 'Assistant'
                    : role === 'user'
                      ? 'User'
                      : isToolEntry
                        ? 'Tool'
                        : 'System';

                let content = '';
                if (typeof entry.content === 'string') {
                  content = entry.content;
                } else if (Array.isArray(entry.content)) {
                  content = entry.content
                    .map((chunk: any) => (typeof chunk?.text === 'string' ? chunk.text : ''))
                    .filter(Boolean)
                    .join('\n');
                }

                if (!content.trim()) {
                  continue;
                }

                if (isToolEntry && content.length > TOOL_RESPONSE_PREVIEW_LIMIT) {
                  content =
                    content.slice(0, TOOL_RESPONSE_PREVIEW_LIMIT) +
                    '… [tool output truncated to 500 chars]';
                }

                transcriptParts.push(`${roleLabel}: ${content}`);
              } catch (parseError) {
                // Skip invalid lines
              }
            }

            if (transcriptParts.length === 0) {
              return null;
            }

            const transcript = transcriptParts.join('\n');
            return [
              `You are resuming an ongoing Aglit ${providerName} session.`,
              'Use the following conversation transcript to continue seamlessly:',
              '',
              transcript,
              '',
              'Continue the conversation naturally from this context.',
            ].join('\n');
          } catch (error) {
            console.warn(
              `⚠️ [ProviderInvocationRouter] Failed to build ${providerName} conversation prefill:`,
              error
            );
            return null;
          }
        };

        const conversationPrefill = hasConversationHistory
          ? buildConversationPrefill(effectiveProvider === 'claude' ? 'Claude' : 'Codex')
          : null;

        if (conversationPrefill) {
          verboseLog(
            `📜 [ProviderInvocationRouter] Conversation prefill built (${conversationPrefill.length} chars)`
          );
        }

        // Build the effective query with conversation history and/or system prompt
        let effectiveQuery = query;
        const promptParts: string[] = [];
        if (systemPromptForSession) {
          promptParts.push(`System: ${systemPromptForSession}`);
        }
        if (conversationPrefill) {
          promptParts.push(conversationPrefill);
        }
        promptParts.push(query);
        effectiveQuery = promptParts.join('\n\n');

        if (!['claude', 'codex'].includes(effectiveProvider)) {
          throw new Error(`Unknown provider: ${effectiveProvider}`);
        }

        // Ensure provider invocation runs inside the session directory so all tools share it
        const workingDir = path.resolve(sessionPath);

        sessionOrchestratorService
          .startInvocation({
            provider: effectiveProvider,
            agentId,
            sessionId: actualSessionId,
            sessionPath,
            prompt: effectiveQuery,
            agentConfig,
            workingDirectory: workingDir,
            toolCatalogSection,
          })
          .then(invocationHandle => {
            startProviderInvocation(invocationHandle);
          })
          .catch(specError => {
            console.error(
              '❌ [ProviderInvocationRouter] Failed to create provider invocation spec:',
              specError
            );
            const errorPayload = {
              type: 'error',
              error:
                specError instanceof Error ? specError.message : 'Failed to create invocation spec',
            };

            if (!res.headersSent && !res.writableEnded) {
              try {
                res.write(`data: ${JSON.stringify(errorPayload)}\n\n`);
              } catch (writeError) {
                console.warn(
                  '⚠️ [ProviderInvocationRouter] Failed to send invocation spec error:',
                  writeError
                );
              }
            }

            if (!res.writableEnded) {
              res.end();
            }

            resolve();
          });

        const startProviderInvocation = (invocationHandle: ProviderInvocationHandle) => {
          const appPath = PathManager.getAppInstallationPath();

          let codexPromptForLogging: string | null = null;
          let providerLogStream: fs.WriteStream | null = null;

          const appendProviderLog = (channel: 'stdout' | 'stderr', data: string) => {
            if (!providerLogStream || !data) {
              return;
            }
            try {
              const timestamp = new Date().toISOString();
              providerLogStream.write(`[${channel.toUpperCase()} ${timestamp}] ${data}`);
              if (!data.endsWith('\n')) {
                providerLogStream.write('\n');
              }
            } catch (error) {
              console.warn(
                '⚠️ [ProviderInvocationRouter] Failed to write provider log chunk:',
                error
              );
            }
          };

          if (effectiveProvider === 'codex') {
            const combinedPrompt = effectiveQuery;

            verboseLog(
              `📝 [ProviderInvocationRouter] Codex final prompt (${combinedPrompt.length} chars):`
            );
            verboseLog(`   - Has conversation prefill: ${!!conversationPrefill}`);
            verboseLog(`   - Effective query: ${effectiveQuery.substring(0, 100)}...`);
            verboseLog(`   - Combined prompt preview: ${combinedPrompt.substring(0, 300)}...`);

            codexPromptForLogging = combinedPrompt;

            const codexLogPath = path.join(sessionPath, 'codex-cli.log');
            try {
              providerLogStream = fs.createWriteStream(codexLogPath, { flags: 'a' });
              providerLogStream?.write(
                `\n=== Codex invocation started ${new Date().toISOString()} ===\n`
              );
              providerLogStream?.write(`[PROMPT PREVIEW] ${combinedPrompt.slice(0, 4000)}\n`);
            } catch (error) {
              console.warn('⚠️ [ProviderInvocationRouter] Failed to open Codex log file:', error);
              providerLogStream = null;
            }
          }

          // Log the user's message to conversation.jsonl (unless suppressed)
          if (!suppressUserMessageLog) {
            const userLogEntry = {
              role: 'user',
              content: query,
              timestamp: new Date().toISOString(),
              metadata: {
                provider: effectiveProvider,
                mode: 'one-shot',
                ...(effectiveModel ? { model: effectiveModel } : {}),
              },
            };
            fs.appendFileSync(conversationLogPath, JSON.stringify(userLogEntry) + '\n', 'utf-8');
            verboseLog('📝 [ProviderInvocationRouter] Logged user message to conversation.jsonl');
          } else {
            verboseLog(
              '🔇 [ProviderInvocationRouter] Skipped logging user message to conversation.jsonl (suppressUserMessageLog=true)'
            );
          }

          // Configure .claude.json for this session (if using Claude)
          if (effectiveProvider === 'claude') {
            const claudeConfigPath = path.join(os.homedir(), '.claude.json');
            let config: any = { projects: {} };

            if (fs.existsSync(claudeConfigPath)) {
              try {
                const configContent = fs.readFileSync(claudeConfigPath, 'utf-8');
                config = JSON.parse(configContent);
                if (!config.projects) {
                  config.projects = {};
                }
              } catch (error) {
                console.warn('⚠️  Failed to parse existing .claude.json, creating new config');
                config = { projects: {} };
              }
            }

            // Add/update project config for this session
            const serverName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
            const nodeExecutablePath = PathManager.getNodeExecutablePath();
            const mcpStandalonePath = PathManager.getMCPStandalonePath();

            config.projects[sessionPath] = {
              ...config.projects[sessionPath],
              mcpServers: {
                ...(config.projects[sessionPath]?.mcpServers || {}),
                [serverName]: {
                  type: 'stdio',
                  command: nodeExecutablePath,
                  args: [mcpStandalonePath, '--agent-id', agentId],
                  env: {
                    AGLIT_AI_PATH: appPath,
                    AGLIT_SESSION_PATH: sessionPath,
                    AGLIT_MCP_ORIGINAL_PATH: mcpStandalonePath,
                    AGLIT_MCP_ORIGINAL_NODE: nodeExecutablePath,
                  },
                },
              },
              allowedTools: config.projects[sessionPath]?.allowedTools || [],
              hasTrustDialogAccepted: config.projects[sessionPath]?.hasTrustDialogAccepted || false,
              bypassPermissionsModeAccepted: true, // Enable bypass for one-shot mode
            };

            // Write back to file
            fs.writeFileSync(claudeConfigPath, JSON.stringify(config, null, 2), 'utf-8');
          }

          const startTime = Date.now();
          let finished = false;
          const spawnReadyTimeout: NodeJS.Timeout | null = null;
          let assistantOutput = ''; // Accumulate assistant response for logging
          let primaryResponseClosed = false;
          let primaryWriteFailed = false;
          let terminationTimeout: NodeJS.Timeout | null = null;
          let childExitCode: number | null = null;
          let childExitSignal: NodeJS.Signals | null = null;
          const autoStartBrowserStream = enableBrowserStreamFlag;
          const autoStartDesktopStream = enableAppStreamFlag;
          let browserStreamAutoStarted = false;
          let completionDetails: { exitCode: number; duration: number } | null = null;
          let sessionStopDispatched = false;
          let agentRequestedStop = false;
          let agentRequestedStopReason: string | null = null;
          type CompletionCause = 'agent_stop' | 'provider_exit' | 'process_error' | 'manual_cancel';
          let sessionCompletionCause: CompletionCause | null = null;
          let sessionFinalizationPromise: Promise<void> | null = null;
          let toolErrorAbortTimer: NodeJS.Timeout | null = null;
          const browserFrameThrottle = new Map<string, FrameThrottleState>();
          const desktopFrameThrottle = new Map<string, FrameThrottleState>();
          // Always use actualSessionId as registry key to match emitEventToSession lookup
          const registryStreamId = actualSessionId;

          const flushPendingThrottle = (state: FrameThrottleState | undefined) => {
            if (!state?.pending) {
              return;
            }
            const pendingEmit = state.pending;
            state.pending = null;
            try {
              const result = pendingEmit();
              if (result && typeof (result as Promise<unknown>).then === 'function') {
                (result as Promise<unknown>).catch(error => {
                  console.error('❌ [FrameEmission] Error flushing pending frame:', error);
                });
              }
            } catch (error) {
              console.error('❌ [FrameEmission] Error flushing pending frame:', error);
            }
          };

          const clearFrameThrottle = (map: Map<string, FrameThrottleState>, sessionKey: string) => {
            const state = map.get(sessionKey);
            if (!state) {
              return;
            }
            if (state.timeout) {
              clearTimeout(state.timeout);
              state.timeout = null;
            }
            flushPendingThrottle(state);
            map.delete(sessionKey);
          };

          const enqueueFrameEmission = (
            map: Map<string, FrameThrottleState>,
            sessionKey: string,
            interval: number,
            emit: () => void | Promise<void>
          ) => {
            const now = Date.now();
            let existingState = map.get(sessionKey);
            if (!existingState) {
              existingState = { lastSent: 0, pending: null, timeout: null };
              map.set(sessionKey, existingState);
            }
            const state = existingState;

            const safeEmit = () => {
              try {
                const result = emit();
                // Handle both sync and async callbacks
                if (result && typeof result.then === 'function') {
                  result.catch((error: Error) => {
                    console.error('❌ [FrameEmission] Error in async frame emission:', error);
                  });
                }
              } catch (error) {
                console.error('❌ [FrameEmission] Error in frame emission:', error);
              }
            };

            if (now - state.lastSent >= interval) {
              state.lastSent = now;
              safeEmit();
              return;
            }

            state.pending = emit;
            if (!state.timeout) {
              const delay = Math.max(0, interval - (now - state.lastSent));
              state.timeout = setTimeout(() => {
                state.timeout = null;
                const pendingEmit = state.pending;
                state.pending = null;
                if (pendingEmit) {
                  state.lastSent = Date.now();
                  try {
                    const result = pendingEmit();
                    if (result && typeof result.then === 'function') {
                      result.catch((error: Error) => {
                        console.error('❌ [FrameEmission] Error in async frame emission:', error);
                      });
                    }
                  } catch (error) {
                    console.error('❌ [FrameEmission] Error in frame emission:', error);
                  }
                }
              }, delay);
            }
          };

          // eslint-disable-next-line prefer-const
          let safeWrite: (
            event: Record<string, unknown>,
            options?: { skipDispatch?: boolean }
          ) => void;
          const safeWriteWrapper = (
            event: Record<string, unknown>,
            options?: { skipDispatch?: boolean }
          ) => safeWrite(event, options);

          const {
            streamRegistry,
            browser: { startBrowserStream, stopBrowserStream },
            desktop: {
              resolveStreamKeyFromPayload: resolveDesktopStreamKey,
              startDesktopStream,
              stopDesktopStream,
            },
            app: {
              resolveStreamKeyFromPayload: resolveAppStreamKey,
              startAppStream,
              stopAppStream,
            },
          } = liveStreamInteractivityService.createSessionInteractivity({
            sessionId: actualSessionId,
            agentId,
            browserService,
            desktopCapturerService,
            desktopService,
            liveStreamStateService,
            sessionReplayService,
            storageManager,
            browserFrameThrottle,
            desktopFrameThrottle,
            clearFrameThrottle,
            enqueueFrameEmission,
            safeWrite: safeWriteWrapper,
          });

          const startSessionReplayFinalization = (): Promise<void> | null => {
            if (!agentId) {
              return null;
            }

            if (!sessionFinalizationPromise) {
              sessionFinalizationPromise = sessionReplayService
                .finalizeSessionBeforeCancel({
                  sessionId: actualSessionId,
                  agentId,
                  browserService,
                  desktopService,
                  desktopCapturerService,
                  terminalService,
                  storageManager,
                })
                .catch(error => {
                  console.warn(
                    `⚠️ [ProviderInvocationRouter] Failed to finalize session replay for ${actualSessionId}:`,
                    error
                  );
                })
                .finally(() => {
                  sessionFinalizationPromise = null;
                });
            }

            return sessionFinalizationPromise;
          };

          // Function to check if all conditions are met to send complete event
          const ensureCompletionDetails = () => {
            if (!completionDetails) {
              completionDetails = {
                exitCode: agentRequestedStop ? -1 : 0,
                duration: Date.now() - startTime,
              };
            }
          };

          const checkAndSendSessionStop = async () => {
            if (sessionStopDispatched) {
              return;
            }
            const hasAgentStop = agentRequestedStop;
            const hasProcessCompleted = finished && completionDetails;

            if (!hasAgentStop && !hasProcessCompleted) {
              return;
            }

            ensureCompletionDetails();

            if (!finished) {
              finished = true;
              try {
                invocationHandle.kill('SIGTERM');
              } catch (killError) {
                verboseLog('⚠️ [ProviderInvocationRouter] Failed to kill invocation on stop request', killError);
              }
              cleanupResources();
            }

            const pendingApprovals =
              toolApprovalService.listPendingApprovalsForSession(actualSessionId);
            const hasPendingApproval = pendingApprovals.length > 0;

            // Once the provider process has exited (`finished === true`), we no longer
            // block session_stop on awaited first frames. Any lingering desktop streams
            // (for example, streams preserved after a tool error) should not keep the UI
            // from marking the session complete.
            const hasDesktopStreamWaiting = false;
            const activeDesktopStreamCount = streamRegistry.countDesktopStreams();

            if ((hasAgentStop || !hasPendingApproval) && !hasDesktopStreamWaiting) {
              const completionCauseLabel = sessionCompletionCause ?? (hasAgentStop ? 'agent_stop' : 'provider_exit');
              console.log(
                `🛑 [ProviderInvocationRouter] Session ${actualSessionId} completed, stopping all streams (desktop count: ${activeDesktopStreamCount}, cause: ${completionCauseLabel}, pendingApproval: ${hasPendingApproval})`
              );
              try {
                await Promise.all([
                stopDesktopStream('session_complete'),
                stopAppStream('session_complete'),
                ]);
                console.log(
                  `✅ [ProviderInvocationRouter] All streams stopped for session ${actualSessionId}`
                );
              } catch (streamStopError) {
                console.warn(
                  `⚠️ [ProviderInvocationRouter] Failed to stop streams during session completion for ${actualSessionId}:`,
                  streamStopError
                );
              } finally {
                if (desktopCapturerService) {
                  try {
                    await desktopCapturerService.stopAllCaptures();
                  } catch (cleanupError) {
                    console.warn(
                      `⚠️ [ProviderInvocationRouter] Failed to cleanup desktop captures for ${actualSessionId}:`,
                      cleanupError
                    );
                  }
                }
              }
              const preparationPromise = startSessionReplayFinalization();
              if (preparationPromise) {
                try {
                  await preparationPromise;
                } catch {
                  // Errors already logged inside startSessionReplayFinalization()
                }
              }

              // All conditions satisfied - send stop notification
              verboseLog(
                '✅ [ProviderInvocationRouter] All conditions met, sending session_stop:',
                {
                  sessionId: actualSessionId,
                  agentId,
                  hasPendingApproval,
                  hasDesktopStreamWaiting,
                  completionCause: completionCauseLabel,
                }
              );

              // Mark session as completed in registry
              const finalCompletionDetails = completionDetails as {
                exitCode: number;
                duration: number;
              };

              const stopReason =
                (agentRequestedStop && agentRequestedStopReason) ||
                (finalCompletionDetails.exitCode === 0 ? 'completed' : 'failed');

              safeWrite({
                type: 'session_stop',
                completionCause: completionCauseLabel,
                reason: stopReason,
                success: finalCompletionDetails.exitCode === 0,
                exitCode: finalCompletionDetails.exitCode,
                duration: finalCompletionDetails.duration,
                sessionId: actualSessionId,
                agentId,
                status: 'ended',
              });
              // NOTE: Do NOT clear terminal streams here - they need to remain visible in replay mode
              // The terminal backlog has already been finalized and saved to state.json via finalizeTerminalStreams()
              // streamRegistry.clearTerminalStreams(actualSessionId); // REMOVED

              await finalizeQueuedMessage('completed');

              // Fully remove the invocation so it no longer appears as active
              unregisterProviderInvocation(registryStreamId);
              if (agentId && actualSessionId) {
                try {
                  liveStreamStateService.clearSessionState(agentId, actualSessionId);
                } catch (cleanupError) {
                  console.warn(
                    `⚠️ [ProviderInvocationRouter] Failed to clear live-stream state for ${actualSessionId}:`,
                    cleanupError
                  );
                }
              }

              sessionStopDispatched = true;

              if (!res.writableEnded) {
                res.end();
              }
            } else {
              verboseLog('⏸️ [ProviderInvocationRouter] Cannot send session_stop yet:', {
                sessionId: actualSessionId,
                hasPendingApproval,
                hasDesktopStreamWaiting,
                activeDesktopStreamsCount: activeDesktopStreamCount,
              });
            }
          };

          const isDesktopStreamPayload = (payload: any): boolean => {
            if (!payload || typeof payload !== 'object') {
              return false;
            }

            // Check streamMode first (desktop_stream_begin/frame events have this)
            const streamMode = payload.streamMode as string | undefined;
            if (streamMode === 'desktop') {
              return true;
            }

            // Check tool provider name for tool events
            const toolName = payload.toolName as string | undefined;
            if (toolName && typeof toolName === 'string') {
              // Desktop provider tools (1p_desktop_*) -> desktop stream
              if (toolName.startsWith('1p_desktop_')) {
                return true;
              }
              // App provider tools (1p_app_*) -> app stream (not desktop)
              if (toolName.startsWith('1p_app_')) {
                return false;
              }
            }

            return false;
          };

          const startAppOrDesktopStream = (payload: any) => {
            if (!payload || typeof payload !== 'object') {
              return;
            }
            const isDesktop = isDesktopStreamPayload(payload);
            const isAppTool = payload.toolName?.startsWith('1p_app_');
            verboseLog(
              `🖥️ [ProviderInvocationRouter] Starting ${isDesktop ? 'desktop' : 'app'} stream`,
              {
                toolName: payload.toolName,
                isDesktop,
                isAppTool,
                sessionId: actualSessionId,
                startDesktopStreamType: typeof startDesktopStream,
                startAppStreamType: typeof startAppStream,
              }
            );
            try {
              if (isDesktop) {
                verboseLog('🔍 [ProviderInvocationRouter] About to call startDesktopStream');
                void startDesktopStream(payload);
                verboseLog('✅ [ProviderInvocationRouter] startDesktopStream call completed');
              } else {
                verboseLog('🔍 [ProviderInvocationRouter] About to call startAppStream');
                void startAppStream(payload);
                verboseLog('✅ [ProviderInvocationRouter] startAppStream call completed');

                // Also start desktop stream when app tools are used
                // This allows debugging by showing full desktop context alongside app window
                if (isAppTool) {
                  verboseLog(
                    '🖥️ [ProviderInvocationRouter] Also starting desktop stream for app tool'
                  );
                  void startDesktopStream(payload);
                  verboseLog(
                    '✅ [ProviderInvocationRouter] Desktop stream started alongside app stream'
                  );
                }
              }
            } catch (error) {
              console.error('❌ [ProviderInvocationRouter] Error calling stream start:', error);
            }
          };

          safeWrite = (
            event: Record<string, unknown>,
            options: { skipDispatch?: boolean } = {}
          ) => {
            try {
              const now = Date.now();
              const extractTimestamp = (value: unknown): number | null => {
                if (typeof value === 'number' && Number.isFinite(value)) {
                  return value;
                }
                if (typeof value === 'string' && value.trim().length > 0) {
                  const parsed = Date.parse(value);
                  return Number.isNaN(parsed) ? null : parsed;
                }
                return null;
              };

              let sourceTimestamp: number | null = null;
              if (typeof event?.timestamp !== 'undefined') {
                sourceTimestamp = extractTimestamp((event as any).timestamp);
              }
              if (sourceTimestamp === null && typeof (event as any)?.message === 'object') {
                sourceTimestamp = extractTimestamp((event as any).message?.timestamp as unknown);
              }
              if (sourceTimestamp === null && typeof (event as any)?.data === 'object') {
                const eventData = (event as any).data as Record<string, unknown>;
                sourceTimestamp = extractTimestamp(eventData?.timestamp);
                if (sourceTimestamp === null && typeof eventData?.metadata === 'object') {
                  sourceTimestamp = extractTimestamp(
                    (eventData.metadata as Record<string, unknown>)?.timestamp
                  );
                }
              }

              const serverTiming: Record<string, number> = {
                emittedAt: now,
              };
              if (sourceTimestamp !== null) {
                serverTiming.sourceTimestamp = sourceTimestamp;
                const delta = now - sourceTimestamp;
                if (Number.isFinite(delta) && delta >= 0) {
                  serverTiming.ingestLagMs = delta;
                }
              }

              (
                event as Record<string, unknown> & {
                  __serverTiming?: Record<string, number>;
                }
              ).__serverTiming = serverTiming;

              // Only log non-verbose events (skip thinking_full_replace spam)
              const eventType = typeof event?.type === 'string' ? event.type : 'unknown';
              const normalizedEventType = eventType;
              const shouldLog = !['thinking_full_replace', 'thinking'].includes(
                normalizedEventType
              );
              if (normalizedEventType === 'message_added') {
                try {
                  const payload = (event as any).message ?? (event as any).data ?? {};
                  const rawTimestamp = payload.timestamp;
                  const messageTimestamp =
                    typeof rawTimestamp === 'number'
                      ? rawTimestamp
                      : typeof rawTimestamp === 'string'
                        ? Date.parse(rawTimestamp)
                        : NaN;
                  if (!Number.isNaN(messageTimestamp)) {
                    const lagMs = Date.now() - messageTimestamp;
                    if (lagMs > 500) {
                      verboseLog(
                        `⏱️ [ProviderInvocationRouter] message_added lag: ${lagMs}ms (session ${actualSessionId})`
                      );
                    }
                  }
                } catch {
                  // ignore metadata parsing failures
                }
              }

              if (
                shouldLog &&
                ![
                  'browser_stream_frame',
                  'browser_stream_begin',
                  'browser_stream_end',
                  'browser_console_stream_frame',
                  'browser_console_stream_begin',
                  'browser_console_stream_end',
                  'desktop_stream_frame',
                  'desktop_stream_begin',
                  'desktop_stream_end',
                ].includes(normalizedEventType)
              ) {
                verboseLog(
                  '[One-shot][SSE]',
                  normalizedEventType,
                  JSON.stringify(event).slice(0, 200)
                );
              }

              if (!primaryResponseClosed && !res.writableEnded) {
                try {
                  res.write(`data: ${JSON.stringify(event)}\n\n`);
                } catch (writeError) {
                  primaryResponseClosed = true;
                  if (!primaryWriteFailed) {
                    primaryWriteFailed = true;
                    console.warn(
                      '⚠️ [ProviderInvocationRouter] Primary response stream closed; continuing session via SSE subscribers.'
                    );
                  }
                }
              }

              // Broadcast to subscribers (e.g., per-session SSE endpoints)
              // Use broadcastToSubscribers to avoid infinite loop (safeWrite IS the primary writeEvent)
              broadcastToSubscribers(registryStreamId, event);

              // Update lastActivity in registry for this session
              if (actualSessionId) {
                const allInvocations = getActiveProviderInvocations();
                const sessionInvocation = allInvocations.find(
                  inv => inv.sessionId === actualSessionId
                );
                if (sessionInvocation) {
                  const registryEntry = getProviderInvocationEntry(sessionInvocation.streamId);
                  if (registryEntry) {
                    registryEntry.lastActivity = now;
                  }
                }
              }

              if (!options.skipDispatch && agentId && actualSessionId) {
                const payload = (event as any).data ?? (event as any);
                liveStreamChannelRegistry
                  .dispatch(
                    normalizedEventType,
                    (payload ?? null) as Record<string, unknown> | null,
                    event as Record<string, unknown>,
                    {
                      agentId,
                      sessionId: actualSessionId,
                    }
                  )
                  .then(async producedEvents => {
                    if (normalizedEventType === 'browser_stream_end') {
                      // Browser stream ended - no additional action needed
                    }

                    for (const liveEvent of producedEvents) {
                      try {
                        await liveStreamEventStore.appendEvent(agentId, actualSessionId, liveEvent);
                      } catch (persistError) {
                        console.warn(
                          `⚠️ [LiveStream] Failed to append event for ${actualSessionId}:`,
                          persistError
                        );
                      }

                      safeWrite(
                        {
                          type: 'live_stream_event',
                          sessionId: actualSessionId,
                          agentId,
                          event: liveEvent,
                        },
                        { skipDispatch: true }
                      );
                    }
                  })
                  .catch(channelError => {
                    console.warn(
                      `⚠️ [LiveStreamChannelRegistry] Failed to process ${normalizedEventType}:`,
                      channelError
                    );
                  });
              }

              // After forwarding paused_action_resolved event, check if we can complete session
              if (normalizedEventType === 'paused_action_resolved') {
                verboseLog(
                  '✅ [ProviderInvocationRouter] Approval resolved, checking if can complete:',
                  {
                    sessionId: actualSessionId,
                    finished,
                  }
                );
                checkAndSendSessionStop();
              }

              if (browserService) {
                const eventPayload = event as any;
                if (
                  normalizedEventType === 'tool_start' &&
                  isBrowserToolEvent(eventPayload?.data)
                ) {
                  if (toolsProviderService && eventPayload?.data?.toolName) {
                    void (async () => {
                      try {
                        const tool = await toolsProviderService.findTool(
                          eventPayload.data.toolName
                        );
                        if (tool?.browserStreamLabel) {
                          if (!eventPayload.data.metadata) {
                            eventPayload.data.metadata = {};
                          }
                          eventPayload.data.metadata.browserStreamLabel = tool.browserStreamLabel;
                        }
                      } catch (lookupError) {
                        console.warn('⚠️ [Browser] Failed to enrich tool metadata:', lookupError);
                      } finally {
                        await startBrowserStream(eventPayload?.data);
                      }
                    })();
                  } else {
                    void startBrowserStream(eventPayload?.data);
                  }
                } else if (normalizedEventType === 'browser_stream_enable') {
                  const requestData =
                    eventPayload?.data && typeof eventPayload.data === 'object'
                      ? eventPayload.data
                      : eventPayload;
                  const force = requestData?.force === true;
                  const label =
                    typeof requestData?.toolName === 'string' ? requestData.toolName : null;
                  void startBrowserStream(requestData, { force, label: label ?? undefined });
                } else if (normalizedEventType === 'browser_stream_disable') {
                  const reason =
                    typeof eventPayload?.data?.reason === 'string'
                      ? eventPayload.data.reason
                      : undefined;
                  void stopBrowserStream(reason ?? 'disabled');
                } else if (
                  normalizedEventType === 'tool_error' &&
                  isBrowserToolEvent(eventPayload?.data)
                ) {
                  void stopBrowserStream(normalizedEventType);
                } else if (normalizedEventType === 'error') {
                  void stopBrowserStream('error');
                } else if (normalizedEventType === 'session_stop') {
                  if (!autoStartBrowserStream) {
                    const stopReason =
                      typeof (event as any)?.reason === 'string'
                        ? ((event as any).reason as string)
                        : 'session_stop';
                    void stopBrowserStream(stopReason);
                  }
                }
              }

              if (desktopCapturerService) {
                const eventPayload = event as any;
                // Debug logging disabled to reduce console spam
                // verboseLog(
                //   `🔍 [App Stream Check] eventType: "${eventType}", hasData: ${!!eventPayload?.data}`
                // );

                if (normalizedEventType === 'tool_start' && eventPayload?.data) {
                  const toolData = eventPayload.data;
                  const toolName =
                    typeof toolData?.toolName === 'string' ? toolData.toolName : undefined;

                  const invokeStreamStart = () => {
                    if (!isDesktopToolEvent(toolData)) {
                      verboseLog(
                        '❌ [Stream] Not a desktop/app tool event, skipping stream start',
                        {
                          toolName,
                          toolData: JSON.stringify(toolData).substring(0, 200),
                        }
                      );
                      return;
                    }
                    verboseLog('✅ [App Stream] Starting stream for tool_start event', {
                      toolName,
                      hasMetadata: !!toolData?.metadata,
                      metadata: toolData?.metadata,
                      arguments: toolData?.arguments,
                    });
                    startAppOrDesktopStream(toolData);
                  };

                  const metadataBundle =
                    toolData &&
                    toolData.metadata &&
                    typeof toolData.metadata === 'object' &&
                    toolData.metadata !== null &&
                    typeof (toolData.metadata as Record<string, unknown>).desktopAppleBundleId ===
                      'string';

                  const needsEnrichment = toolsProviderService && toolName && !metadataBundle;

                  if (needsEnrichment) {
                    void (async () => {
                      try {
                        if (
                          !toolData.metadata ||
                          typeof toolData.metadata !== 'object' ||
                          toolData.metadata === null
                        ) {
                          toolData.metadata = {};
                        }

                        // Allow open_application to pass bundleId via arguments.
                        if (toolName === '1p_app_open' && toolData.arguments) {
                          const args = toolData.arguments as Record<string, unknown>;
                          const bundleIdArg =
                            typeof args.bundleId === 'string'
                              ? args.bundleId
                              : typeof args.appBundleId === 'string'
                                ? args.appBundleId
                                : undefined;

                          if (bundleIdArg && bundleIdArg.trim().length > 0) {
                            toolData.metadata.desktopAppleBundleId = bundleIdArg.trim();
                            verboseLog(
                              `🔧 [App Stream] Using bundleId from arguments: ${bundleIdArg}`
                            );
                          }
                        }

                        if (!toolData.metadata.desktopAppleBundleId) {
                          const toolDefinition = await toolsProviderService.findTool(toolName);
                          if (
                            toolDefinition &&
                            typeof toolDefinition.desktopAppleBundleId === 'string'
                          ) {
                            toolData.metadata.desktopAppleBundleId =
                              toolDefinition.desktopAppleBundleId;
                            verboseLog(
                              `🔧 [App Stream] Enriched tool metadata with bundleId: ${toolDefinition.desktopAppleBundleId}`
                            );
                          }
                        }
                      } catch (error) {
                        console.warn('⚠️  [App Stream] Failed to enrich tool metadata:', error);
                      } finally {
                        invokeStreamStart();
                      }
                    })();
                  } else {
                    invokeStreamStart();
                  }
                } else if (
                  (normalizedEventType === 'tool_result' ||
                    normalizedEventType === 'tool_complete') &&
                  eventPayload?.data &&
                  isDesktopToolEvent(eventPayload.data)
                ) {
                  // Desktop/app streams are already started on tool_start
                  // Don't restart them on tool_complete to avoid duplicate listeners
                  verboseLog(
                    `ℹ️  [Stream] Skipping stream start for ${normalizedEventType} (already started on tool_start)`,
                    { toolName: eventPayload.data.toolName }
                  );
                } else if (
                  normalizedEventType === 'tool_error' &&
                  isDesktopToolEvent(eventPayload?.data)
                ) {
                  const toolNameForLog =
                    typeof eventPayload?.data?.toolName === 'string'
                      ? eventPayload.data.toolName
                      : 'unknown_desktop_tool';
                  console.warn(
                    `⚠️  [Stream] Received tool_error for ${toolNameForLog}; marking desktop/app stream as error.`
                  );
                  if (isAppToolEvent(eventPayload?.data)) {
                    try {
                      const targetStreamKey = resolveAppStreamKey(eventPayload.data);
                      void stopAppStream('error', targetStreamKey);
                    } catch (stopError) {
                      console.warn(
                        `⚠️ [Stream] Failed to flag app stream error for ${toolNameForLog}:`,
                        stopError
                      );
                    }
                  }
                } else if (normalizedEventType === 'error') {
                  void Promise.all([stopDesktopStream('error'), stopAppStream('error')]).then(
                    () => {
                      // After stopping streams, check if session can complete
                      checkAndSendSessionStop();
                    }
                  );
                } else if (normalizedEventType === 'session_stop') {
                  const stopReason =
                    typeof (event as any)?.reason === 'string'
                      ? ((event as any).reason as string)
                      : 'session_stop';
                  agentRequestedStop = true;
                  agentRequestedStopReason = stopReason;
                  sessionCompletionCause = sessionCompletionCause ?? 'agent_stop';
                  void stopDesktopStream(stopReason);
                  void stopAppStream(stopReason);
                  if (!finished) {
                    try {
                      invocationHandle.kill('SIGTERM');
                    } catch (killError) {
                      verboseLog(
                        '⚠️ [ProviderInvocationRouter] Failed to kill invocation after agent stop request',
                        killError
                      );
                    }
                  }
                  checkAndSendSessionStop();
                }
              }
            } catch (writeError) {
              console.warn('⚠️ [ProviderInvocationRouter] Failed to send SSE event:', writeError);
            }
          };

          if (pendingSystemMessage) {
            safeWrite({
              type: 'system_message',
              data: pendingSystemMessage,
              provider: effectiveProvider,
            });
            pendingSystemMessage = null;
          }

          if (effectiveProvider === 'codex') {
            const previewSource =
              codexPromptForLogging ?? (typeof originalQuery === 'string' ? originalQuery : '');
            const previewPrompt = previewSource.replace(/\s+/g, ' ').slice(0, 200);
            // verboseLog('🔧 [ProviderInvocationRouter] Executing Codex command', {
            //   command: invocationHandle.displayCommand,
            //   aglitSessionId: actualSessionId,
            //   promptPreview: previewPrompt,
            // });
          } else {
            // verboseLog(
            //   '🔧 [ProviderInvocationRouter] Executing:',
            //   invocationHandle.displayCommand
            // );
          }
          verboseLog('\n========== ONE-SHOT TERMINAL OUTPUT START ==========');

          // Send start event
          safeWrite({ type: 'start' });
          if (autoStartBrowserStream && !browserStreamAutoStarted) {
            browserStreamAutoStarted = true;
            void startBrowserStream({ toolName: 'browser_auto_stream' });
          }

          if (effectiveProvider === 'codex') {
            try {
              const codexServerName = `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
              const spawnSync = require('child_process').spawnSync;
              const codexCliExecutable = PathManager.getCodexCliPath();
              const mcpStandalonePath = PathManager.getMCPStandalonePath();
              const codexNodeExecutable = PathManager.getNodeExecutablePath();

              const removeCodexServers = () => {
                const serversToRemove = new Set<string>();

                const collectServersFromJson = () => {
                  try {
                    const listResult = spawnSync(
                      codexNodeExecutable,
                      [codexCliExecutable, 'mcp', 'list', '--json'],
                      {
                        env: process.env,
                        stdio: ['ignore', 'pipe', 'pipe'],
                        encoding: 'utf8',
                      }
                    );

                    if (
                      !listResult.error &&
                      typeof listResult.stdout === 'string' &&
                      listResult.stdout.trim()
                    ) {
                      try {
                        const parsed = JSON.parse(listResult.stdout.trim());
                        const extract = (value: any): string[] => {
                          if (Array.isArray(value)) {
                            return value
                              .map(entry =>
                                typeof entry?.name === 'string' ? entry.name.trim() : null
                              )
                              .filter((name): name is string => Boolean(name));
                          }
                          return [];
                        };

                        const fromRoot = extract(parsed);
                        const fromServersArray = extract((parsed as any)?.servers);

                        [...fromRoot, ...fromServersArray].forEach(name => {
                          if (name) {
                            serversToRemove.add(name);
                          }
                        });
                      } catch (parseError) {
                        console.warn(
                          '⚠️ [ProviderInvocationRouter] Failed to parse Codex MCP list JSON:',
                          parseError
                        );
                      }
                    }
                  } catch (jsonError) {
                    console.warn(
                      '⚠️ [ProviderInvocationRouter] Failed to list Codex MCP servers with --json:',
                      jsonError
                    );
                  }
                };

                const collectServersFromText = () => {
                  try {
                    const listResult = spawnSync(
                      codexNodeExecutable,
                      [codexCliExecutable, 'mcp', 'list'],
                      {
                        env: process.env,
                        stdio: ['ignore', 'pipe', 'pipe'],
                        encoding: 'utf8',
                      }
                    );

                    const stdout = typeof listResult.stdout === 'string' ? listResult.stdout : '';
                    stdout
                      .split(/\r?\n/)
                      .map((line: string) => line.trim())
                      .forEach((line: string) => {
                        const match = line.match(/^([A-Za-z0-9._-]+):/);
                        if (match && match[1]) {
                          serversToRemove.add(match[1]);
                        }
                      });
                  } catch (textError) {
                    console.warn(
                      '⚠️ [ProviderInvocationRouter] Failed to list Codex MCP servers (text mode):',
                      textError
                    );
                  }
                };

                collectServersFromJson();
                if (serversToRemove.size === 0) {
                  collectServersFromText();
                }

                // Ensure the target server is removed even if listing returned nothing
                serversToRemove.add(codexServerName);

                for (const serverName of serversToRemove) {
                  try {
                    spawnSync(
                      codexNodeExecutable,
                      [codexCliExecutable, 'mcp', 'remove', serverName],
                      {
                        env: {
                          ...process.env,
                          AGLIT_AI_PATH: appPath,
                          AGLIT_MCP_ORIGINAL_PATH: mcpStandalonePath,
                          AGLIT_MCP_ORIGINAL_NODE: codexNodeExecutable,
                        },
                        stdio: 'ignore',
                      }
                    );
                  } catch (removeError) {
                    console.warn(
                      `⚠️ [ProviderInvocationRouter] Failed to remove Codex MCP server ${serverName}:`,
                      removeError
                    );
                  }
                }
              };

              removeCodexServers();

              try {
                const setupResult = spawnSync(
                  codexNodeExecutable,
                  [
                    codexCliExecutable,
                    'mcp',
                    'add',
                    codexServerName,
                    codexNodeExecutable,
                    '--',
                    mcpStandalonePath,
                    '--agent-id',
                    agentId,
                  ],
                  {
                    env: {
                      ...process.env,
                      AGLIT_AI_PATH: appPath,
                      AGLIT_SESSION_PATH: sessionPath,
                      AGLIT_MCP_ORIGINAL_PATH: mcpStandalonePath,
                      AGLIT_MCP_ORIGINAL_NODE: codexNodeExecutable,
                    },
                    stdio: 'ignore',
                  }
                );

                if (setupResult.error) {
                  console.warn(
                    '⚠️ [ProviderInvocationRouter] Codex MCP add process error:',
                    setupResult.error
                  );
                }
              } catch (setupError) {
                console.warn(
                  '⚠️ [ProviderInvocationRouter] Failed to configure Codex MCP server:',
                  setupError
                );
              }
            } catch (codexEnvError) {
              console.warn(
                '⚠️ [ProviderInvocationRouter] Failed to prepare Codex environment directories:',
                codexEnvError
              );
            }
          }

          const terminateChild = (signal: NodeJS.Signals = 'SIGTERM') => {
            invocationHandle.kill(signal);
          };

          const scheduleForceKill = (reason: string) => {
            if (terminationTimeout) {
              return;
            }
            terminationTimeout = setTimeout(() => {
              terminationTimeout = null;
              if (childExitCode === null && childExitSignal === null && !finished) {
                verboseLog(
                  `🛑 [ProviderInvocationRouter] Force killing CLI process after ${reason}`
                );
                terminateChild('SIGKILL');
              }
            }, 5000);
          };

          const requestAbortDueToToolError = (toolName?: string) => {
            if (finished || toolErrorAbortTimer) {
              return;
            }
            console.warn(
              `⚠️ [ProviderInvocationRouter] Tool error reported by ${
                toolName ?? 'unknown tool'
              }; terminating one-shot session`
            );
            toolErrorAbortTimer = setTimeout(() => {
              toolErrorAbortTimer = null;
              if (finished) {
                return;
              }
              terminateChild('SIGTERM');
              scheduleForceKill('tool_error');
            }, 250);
          };

          registerProviderInvocation(registryStreamId, {
            process: { kill: invocationHandle.kill },
            agentId,
            startTime: Date.now(),
            sessionId: actualSessionId,
            writeEvent: safeWrite,
            terminate: terminateChild,
            pid: invocationHandle.pid,
            lastActivity: Date.now(),
            agentName: agentConfig?.name,
            title: query || agentConfig?.name,
            provider: effectiveProviderForAgent,
          });
          verboseLog(
            `📦 [ProviderInvocationRouter] Stored CLI process for streamId: ${registryStreamId}`
          );

          invocationHandle.onExit((code, signal) => {
            childExitCode = typeof code === 'number' ? code : null;
            childExitSignal = signal;
          });

          const handleClientDisconnect = () => {
            if (primaryResponseClosed) {
              return;
            }

            primaryResponseClosed = true;
            verboseLog(
              '⚠️ [ProviderInvocationRouter] Primary response stream disconnected; continuing session in background'
            );
          };

          req.on('aborted', handleClientDisconnect);
          res.on('close', handleClientDisconnect);

          // Watch for tool-use/*.json files to stream MCP tool execution events in real-time
          // This is needed because Codex CLI doesn't emit MCP tool events in its JSON stream
          const toolUseDir = path.join(sessionPath, 'tool-use');
          const processedToolFiles = new Map<string, number>();
          const pendingToolFileTimers = new Map<string, NodeJS.Timeout>();
          let watcher: fs.FSWatcher | null = null;

          verboseLog('🔍 [ProviderInvocationRouter] About to set up file watcher for:', toolUseDir);

          // Ensure tool-use directory exists
          if (!fs.existsSync(toolUseDir)) {
            fs.mkdirSync(toolUseDir, { recursive: true });
            verboseLog('📁 [ProviderInvocationRouter] Created tool-use directory:', toolUseDir);
          } else {
            verboseLog(
              '📁 [ProviderInvocationRouter] Tool-use directory already exists:',
              toolUseDir
            );
          }

          const processToolFile = (filename: string) => {
            const toolFilePath = path.join(toolUseDir, filename);

            let stat: fs.Stats;
            try {
              stat = fs.statSync(toolFilePath);
            } catch {
              return;
            }

            const previous = processedToolFiles.get(filename);
            if (previous !== undefined && stat.mtimeMs <= previous) {
              verboseLog(`⏭️ [ProviderInvocationRouter] Skipping unchanged tool file: ${filename}`);
              return;
            }

            let toolFileContent: string;
            try {
              toolFileContent = fs.readFileSync(toolFilePath, 'utf-8');
            } catch (readError) {
              console.warn(
                `⚠️ [ProviderInvocationRouter] Failed to read tool file ${filename}:`,
                readError
              );
              return;
            }

            let toolData: any;
            try {
              toolData = JSON.parse(toolFileContent);
            } catch (parseError) {
              console.warn(
                `⚠️ [ProviderInvocationRouter] Tool file not yet valid JSON, skipping: ${filename}`
              );
              return;
            }

            processedToolFiles.set(filename, stat.mtimeMs);

            const timestampMatch = filename.match(/^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)/);
            const timestamp = timestampMatch
              ? timestampMatch[1].replace(/-(\d{2})-(\d{2})Z$/, ':$1:$2Z')
              : new Date().toISOString();

            const toolName = toolData.request?.toolName || toolData.toolName || 'unknown';
            const toolArguments = toolData.request?.arguments || toolData.arguments || {};
            const argumentsHash = computeArgumentsHash(toolArguments);
            const resolvedIdentifier = resolveToolIdentifier(toolName, toolData.metadata);

            let resolvedToolId = filename.replace('.json', '');
            let matchedIndex = -1;

            if (argumentsHash) {
              const existingEntries = codexMcpToolIndex.get(argumentsHash);
              if (existingEntries && existingEntries.length > 0) {
                const candidateIndex = existingEntries.findIndex(entry => {
                  const candidateIdentifier = resolveToolIdentifier(entry.toolName, null);
                  return (
                    candidateIdentifier === resolvedIdentifier || entry.toolId === resolvedToolId
                  );
                });
                const candidate =
                  candidateIndex >= 0
                    ? existingEntries.splice(candidateIndex, 1)[0]
                    : existingEntries.shift();

                if (candidate) {
                  resolvedToolId = candidate.toolId;
                }

                if (!existingEntries || existingEntries.length === 0) {
                  codexMcpToolIndex.delete(argumentsHash);
                } else {
                  codexMcpToolIndex.set(argumentsHash, existingEntries);
                }
              }
            }

            if (matchedIndex === -1) {
              matchedIndex = toolExecutions.findIndex(tool => {
                if (!tool || typeof tool?.id !== 'string') {
                  return false;
                }
                const toolIdentifier = resolveToolIdentifier(tool.toolName, tool.metadata);
                return (
                  tool.id === resolvedToolId ||
                  (argumentsHash &&
                    typeof tool?.metadata?.argumentsHash === 'string' &&
                    tool.metadata.argumentsHash === argumentsHash &&
                    toolIdentifier === resolvedIdentifier)
                );
              });

              if (matchedIndex !== -1) {
                resolvedToolId = toolExecutions[matchedIndex].id;
              }
            }

            if (matchedIndex === -1 && argumentsHash) {
              matchedIndex = toolExecutions.findIndex(tool => {
                if (!tool || typeof tool?.metadata?.argumentsHash !== 'string') {
                  return false;
                }
                return (
                  tool.metadata.argumentsHash === argumentsHash &&
                  resolveToolIdentifier(tool.toolName, tool.metadata) === resolvedIdentifier
                );
              });
              if (matchedIndex !== -1) {
                resolvedToolId = toolExecutions[matchedIndex].id;
              }
            }

            const isTerminalTool =
              typeof toolName === 'string' && toolName.startsWith('1p_terminal_');

            const toolStartMetadata: Record<string, unknown> = {
              provider: effectiveProvider,
              source: 'codex_mcp',
              sessionId: actualSessionId,
              toolUseFileName: filename,
              toolUseFilePath: toolFilePath,
              isExecuting: true,
            };
            if (argumentsHash) {
              toolStartMetadata.argumentsHash = argumentsHash;
            }
            if (isTerminalTool) {
              toolStartMetadata.isTerminalStream = true;
            }

            if (matchedIndex === -1) {
              toolExecutions.push({
                id: resolvedToolId,
                toolName,
                arguments: toolArguments,
                result: null,
                isError: false,
                timestamp: new Date(timestamp),
                metadata: toolStartMetadata,
              });

              verboseLog(
                '🔧 [ProviderInvocationRouter] MCP tool execution detected for Codex (fallback start):',
                toolName
              );

              safeWrite({
                type: 'tool_start',
                data: {
                  id: resolvedToolId,
                  toolName,
                  arguments: toolArguments,
                  timestamp,
                  metadata: toolStartMetadata,
                },
              });

              matchedIndex = toolExecutions.length - 1;
            } else {
              toolExecutions[matchedIndex] = {
                ...toolExecutions[matchedIndex],
                toolName,
                arguments: toolArguments,
                metadata: {
                  ...(toolExecutions[matchedIndex].metadata || {}),
                  ...toolStartMetadata,
                },
              };
            }

            const resolvedIndex =
              matchedIndex >= 0 ? matchedIndex : Math.max(toolExecutions.length - 1, 0);

            const resultPayload = toolData.response || toolData.result;
            const isError = toolData.isError || false;
            const {
              payload: limitedResultPayload,
              truncated: responseTruncated,
              originalSizeBytes: originalResponseBytes,
            } = clampToolResponsePayload(resultPayload);

            const completionMetadata: Record<string, unknown> = {
              ...(toolExecutions[resolvedIndex]?.metadata || {}),
              provider: effectiveProvider,
              source: 'codex_mcp',
              sessionId: actualSessionId,
              toolUseFileName: filename,
              toolUseFilePath: toolFilePath,
              isExecuting: false,
            };
            if (argumentsHash) {
              completionMetadata.argumentsHash = argumentsHash;
            }
            if (isTerminalTool) {
              completionMetadata.isTerminalStream = true;
            }
            if (responseTruncated) {
              completionMetadata.truncatedResponseBytes = originalResponseBytes;
              verboseLog(
                `⚠️ [ProviderInvocationRouter] Truncated tool response for ${toolName} (${originalResponseBytes} bytes > ${TOOL_RESPONSE_BYTE_LIMIT})`
              );
            }

            toolExecutions[resolvedIndex] = {
              ...toolExecutions[resolvedIndex],
              toolName,
              arguments: toolArguments,
              result: limitedResultPayload,
              isError,
              timestamp: new Date(timestamp),
              metadata: completionMetadata,
              fullToolData: toolData,
            };

            verboseLog(
              '✅ [ProviderInvocationRouter] MCP tool execution completed for Codex:',
              toolName
            );

            const completePayload = {
              id: resolvedToolId,
              toolName,
              arguments: toolArguments,
              result: limitedResultPayload,
              isError,
              timestamp,
              metadata: completionMetadata,
              fullToolData: toolData,
            };

            safeWrite({
              type: 'tool_complete',
              data: completePayload,
            });

            if (isError) {
              const errorText =
                extractToolErrorText(toolData.error) ??
                extractToolErrorText(resultPayload) ??
                extractToolErrorText(toolData);

              safeWrite({
                type: 'tool_error',
                data: {
                  ...completePayload,
                  error: errorText,
                  metadata: {
                    ...(completePayload.metadata || {}),
                    isExecuting: false,
                  },
                },
              });
            }

            try {
              const toolLogEntry = {
                role: 'tool',
                tool_name: toolName,
                tool_use_id: resolvedToolId,
                content: limitedResultPayload || '',
                arguments: toolArguments,
                is_error: isError || false,
                timestamp: new Date(timestamp).toISOString(),
                metadata: {
                  provider: effectiveProvider,
                  mode: 'one-shot',
                },
              };
              fs.appendFileSync(conversationLogPath, JSON.stringify(toolLogEntry) + '\n', 'utf-8');
            } catch (error) {
              console.warn(
                '⚠️  [ProviderInvocationRouter] Failed to log MCP tool execution:',
                error
              );
            }
          };

          const scheduleToolFileProcessing = (filename: string) => {
            const existingTimer = pendingToolFileTimers.get(filename);
            if (existingTimer) {
              clearTimeout(existingTimer);
            }

            const timer = setTimeout(() => {
              pendingToolFileTimers.delete(filename);
              processToolFile(filename);
            }, 50);

            pendingToolFileTimers.set(filename, timer);
          };

          const isCodexProvider = effectiveProvider === 'codex';
          const isClaudeProvider = effectiveProvider === 'claude';

          const shouldWatchToolFiles = isCodexProvider || isClaudeProvider;
          if (shouldWatchToolFiles) {
            try {
              watcher = fs.watch(toolUseDir, (eventType: string, filename: string) => {
                verboseLog(
                  `📂 [ProviderInvocationRouter] File watcher triggered: eventType=${eventType}, filename=${filename}`
                );

                if (!filename || !filename.endsWith('.json')) {
                  verboseLog(`⏭️ [ProviderInvocationRouter] Skipping non-JSON file: ${filename}`);
                  return;
                }

                scheduleToolFileProcessing(filename);
              });

              verboseLog(
                '👀 [ProviderInvocationRouter] Watching for MCP tool files in:',
                toolUseDir
              );
            } catch (watchError) {
              console.warn(
                '⚠️ [ProviderInvocationRouter] Failed to setup file watcher:',
                watchError
              );
            }
          } else {
            verboseLog(
              `⏭️ [ProviderInvocationRouter] Skipping MCP tool file watcher for provider: ${effectiveProvider}`
            );
          }

          // Track tool executions for persistence to conversation.jsonl
          const toolExecutions: any[] = [];
          const blockedCommandIds = new Set<string>();
          const codexMcpToolIndex = new Map<string, CodexMcpToolStartInfo[]>();

          let codexLineBuffer = '';
          let codexPendingTool: CodexToolExecutionState | null = null;
          let lastClaudeThinkingSnapshot = '';
          let pendingClaudeSnapshot: string | null = null;
          let claudeBuffer = '';

          const safeParseJson = (value: string) => {
            try {
              return JSON.parse(value);
            } catch (_) {
              return null;
            }
          };

          // Helper to log assistant messages immediately to conversation.jsonl
          const logAssistantMessage = (
            content: string,
            options?: {
              metadata?: Record<string, unknown>;
              skipConversationLog?: boolean;
            }
          ) => {
            if (!content.trim()) return;

            const baseMetadata: Record<string, unknown> = {
              provider: effectiveProvider,
              mode: 'one-shot',
            };

            const mergedMetadata =
              options?.metadata && Object.keys(options.metadata).length > 0
                ? { ...baseMetadata, ...options.metadata }
                : baseMetadata;

            if (options?.skipConversationLog) {
              return;
            }

            try {
              const assistantLogEntry = {
                role: 'assistant',
                content,
                timestamp: new Date().toISOString(),
                metadata: mergedMetadata,
              };
              fs.appendFileSync(
                conversationLogPath,
                JSON.stringify(assistantLogEntry) + '\n',
                'utf-8'
              );
            } catch (error) {
              console.warn('⚠️ [ProviderInvocationRouter] Failed to log assistant message:', error);
            }
          };

          const handleBlockedCommandExecution = (params: {
            toolId?: string;
            commandText?: string;
          }) => {
            const attemptedCommand = params.commandText ? params.commandText.trim() : undefined;
            const guidanceLines = [
              'Direct shell access is disabled in this Aglit session.',
              'Use the MCP terminal tools to run commands instead:',
              '1. Open a terminal with `1p_terminal_open_terminal`.',
              '2. Send commands via `1p_terminal_terminal_type` (include \\n for Enter).',
              '   Use `1p_terminal_file_write` or `1p_terminal_file_update` to edit files directly.',
              '3. Read output with `1p_terminal_view_terminal`.',
              '4. Close terminals with `1p_terminal_close_terminal` when finished.',
            ];
            if (attemptedCommand) {
              guidanceLines.push('', `Attempted command: \`${attemptedCommand}\``);
            }
            const guidance = guidanceLines.join('\n');

            verboseLog(
              '🚫 [Codex] Blocked direct command execution attempt.',
              attemptedCommand ? `Command: ${attemptedCommand}` : ''
            );

            logAssistantMessage(guidance, {
              metadata: {
                blockedCommandExecution: true,
                hidden: true,
                ...(attemptedCommand ? { attemptedCommand } : {}),
              },
            });

            // Don't kill the invocation - let it continue after injecting hidden guidance
          };

          const appendAssistantOutput = (chunk: string) => {
            assistantOutput += chunk;
          };

          const parseCodexTimestamp = (value: string | undefined) => {
            if (!value) {
              return new Date().toISOString();
            }

            const normalized = value.endsWith('Z') ? value : `${value}Z`;
            const parsed = new Date(normalized);
            if (Number.isNaN(parsed.getTime())) {
              return new Date().toISOString();
            }
            return parsed.toISOString();
          };

          const emitCodexToolStart = (toolState: CodexToolExecutionState) => {
            const timestampIso = toolState.startedAtIso || new Date().toISOString();
            const startEvent = {
              type: 'tool_start',
              data: {
                id: toolState.id,
                toolName: toolState.toolName,
                arguments: toolState.arguments,
                timestamp: new Date(timestampIso),
                metadata: {
                  isExecuting: true,
                },
              },
            };

            safeWrite({
              ...startEvent,
              data: {
                ...startEvent.data,
                timestamp: timestampIso,
                metadata: {
                  ...(startEvent.data.metadata || {}),
                  isExecuting: true,
                },
              },
            });
          };

          const normalizeCodexResponse = (rawResult: any, isError: boolean) => {
            if (rawResult && typeof rawResult === 'object') {
              const response = rawResult;
              response.isError = Boolean(isError || response.isError);
              response._meta = {
                ...(response._meta || {}),
                source: 'codex',
              };
              return response;
            }

            const fallbackText =
              typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult, null, 2);

            return {
              content: [{ type: 'text', text: fallbackText }],
              isError: Boolean(isError),
              _meta: {
                source: 'codex',
              },
            };
          };

          function extractToolErrorText(input: unknown): string | undefined {
            const normalizeString = (value: string | undefined): string | undefined => {
              if (!value) {
                return undefined;
              }
              const trimmed = stripAnsi(value).trim();
              if (!trimmed) {
                return undefined;
              }
              return trimmed.length > 400 ? `${trimmed.slice(0, 400).trimEnd()}…` : trimmed;
            };

            if (!input) {
              return undefined;
            }

            if (typeof input === 'string') {
              return normalizeString(input);
            }

            if (typeof input !== 'object') {
              return undefined;
            }

            const record = input as Record<string, unknown>;
            const directKeys = ['error', 'message', 'reason', 'description'];
            for (const key of directKeys) {
              const value = record[key];
              if (typeof value === 'string') {
                const normalized = normalizeString(value);
                if (normalized) {
                  return normalized;
                }
              }
            }

            if (Array.isArray(record.content)) {
              const textSegments = record.content
                .map(item => {
                  if (!item || typeof item !== 'object') {
                    return '';
                  }
                  const textValue = (item as Record<string, unknown>).text;
                  return typeof textValue === 'string' ? textValue.trim() : '';
                })
                .filter(Boolean);
              if (textSegments.length > 0) {
                const combined = textSegments.join('\n');
                const normalized = normalizeString(combined);
                if (normalized) {
                  return normalized;
                }
              }
            }

            if (typeof record.result === 'string') {
              const normalized = normalizeString(record.result as string);
              if (normalized) {
                return normalized;
              }
            }

            if (record.response && typeof record.response === 'object') {
              return extractToolErrorText(record.response);
            }

            return undefined;
          }

          const ensureEmbeddedScreenshot = (response: any) => {
            if (!response || typeof response !== 'object') {
              return;
            }
            const content: any[] = Array.isArray(response.content) ? response.content : [];
            if (content.some(item => item && typeof item === 'object' && item.type === 'image')) {
              return;
            }

            const resourceItem = content.find(
              item =>
                item &&
                typeof item === 'object' &&
                item.type === 'resource_link' &&
                ((item._meta && item._meta['x-type-subtype'] === 'image') ||
                  (typeof item.mimeType === 'string' && item.mimeType.startsWith('image/')))
            );

            if (!resourceItem) {
              return;
            }

            const meta = (resourceItem as any)._meta || {};
            const defaultSessionDir = path.dirname(toolUseDir);

            const normalizeCandidate = (value: string | undefined): string | null => {
              if (!value || !value.trim()) {
                return null;
              }
              let candidate = value.trim();
              if (candidate.startsWith('file://')) {
                try {
                  candidate = decodeURIComponent(candidate.replace('file://', ''));
                } catch {
                  candidate = candidate.replace('file://', '');
                }
              }
              if (candidate.startsWith('~')) {
                candidate = path.join(os.homedir(), candidate.slice(1));
              } else if (candidate.startsWith('/.aglit-ai/')) {
                candidate = path.join(os.homedir(), candidate.slice(1));
              } else if (!path.isAbsolute(candidate)) {
                candidate = path.join(defaultSessionDir, candidate);
              }
              return candidate;
            };

            const candidatePaths: string[] = [];
            const addCandidate = (value: string | undefined) => {
              const normalized = normalizeCandidate(value);
              if (normalized && !candidatePaths.includes(normalized)) {
                candidatePaths.push(normalized);
              }
            };

            addCandidate(
              (meta && typeof meta.hostScreenshotPath === 'string' && meta.hostScreenshotPath) ||
                undefined
            );
            if (typeof resourceItem.uri === 'string') {
              addCandidate(resourceItem.uri);
            }
            addCandidate(
              (meta && typeof meta.screenshotPath === 'string' && meta.screenshotPath) || undefined
            );

            if (typeof meta.sessionId === 'string' && meta.sessionId.trim()) {
              const sessionRoot = storageManager.getFullFilePath([
                'agents',
                agentId,
                'sessions',
                meta.sessionId.trim(),
              ]);
              addCandidate(path.join(sessionRoot, 'browser', 'screenshot.png'));
            }

            addCandidate(path.join(defaultSessionDir, 'browser', 'screenshot.png'));

            const screenshotPath = candidatePaths.find(candidate => {
              try {
                return fs.existsSync(candidate);
              } catch {
                return false;
              }
            });

            if (!screenshotPath) {
              return;
            }

            let base64: string;
            try {
              const buffer = fs.readFileSync(screenshotPath);
              base64 = buffer.toString('base64');
            } catch (embedError) {
              console.warn(
                '⚠️ [One-shot] Failed to embed screenshot for tool execution:',
                embedError
              );
              return;
            }

            const mimeType =
              (typeof resourceItem.mimeType === 'string' && resourceItem.mimeType) || 'image/png';

    const imageItem = {
      type: 'image',
      mimeType,
      data: base64,
      description:
                (typeof resourceItem.description === 'string' && resourceItem.description) ||
                'Browser Screenshot',
              _meta: {
                ...(meta || {}),
                embedded: true,
                hostScreenshotPath: screenshotPath,
              },
            };

    content.push(imageItem);
    response.content = content;
  };

  const clampToolResponsePayload = (
    payload: any
  ): { payload: any; truncated: boolean; originalSizeBytes?: number } => {
    if (payload === undefined || payload === null) {
      return { payload, truncated: false };
    }

    if (!TOOL_RESPONSE_BYTE_LIMIT || TOOL_RESPONSE_BYTE_LIMIT <= 0) {
      return { payload, truncated: false };
    }

    const isStringPayload = typeof payload === 'string';
    let serialized: string;
    try {
      serialized = isStringPayload ? payload : JSON.stringify(payload);
    } catch {
      return { payload, truncated: false };
    }

    const byteLength = Buffer.byteLength(serialized, 'utf8');
    if (byteLength <= TOOL_RESPONSE_BYTE_LIMIT) {
      return { payload, truncated: false };
    }

    if (isStringPayload) {
      const truncatedText = serialized.slice(0, Math.max(TOOL_RESPONSE_BYTE_LIMIT - 1, 0));
      const message = `${truncatedText}…\n\n[truncated: ${byteLength} bytes > ${TOOL_RESPONSE_BYTE_LIMIT}-byte limit]`;
      return {
        payload: message,
        truncated: true,
        originalSizeBytes: byteLength,
      };
    }

    const preservedContent: any[] = [];
    const previewBudget = Math.max(
      256,
      Math.min(byteLength, Math.floor(TOOL_RESPONSE_BYTE_LIMIT / 2))
    );
    const previewSnippet = serialized.slice(0, previewBudget);
    const previewText =
      previewSnippet + (byteLength > previewBudget ? '…' : '');
    preservedContent.push({
      type: 'text',
      text: `Preview (${previewBudget} of ${byteLength} bytes):\n${previewText}`,
    });
    if (Array.isArray(payload.content)) {
      for (const item of payload.content) {
        if (preservedContent.length >= 4) {
          break;
        }
        if (item && typeof item === 'object' && item.type === 'resource_link') {
          preservedContent.push(item);
        }
      }
    }

    preservedContent.push({
      type: 'text',
      text: `Original tool output was ${byteLength} bytes and exceeded the ${TOOL_RESPONSE_BYTE_LIMIT}-byte limit. Use the mirrored files above or rerun a narrower command to inspect the full contents.`,
    });

    const truncatedPayload = {
      isError: Boolean(payload?.isError),
      content: preservedContent,
      _meta: {
        ...(payload?._meta || {}),
        truncated: true,
        originalSizeBytes: byteLength,
        responseLimitBytes: TOOL_RESPONSE_BYTE_LIMIT,
        previewBytes: previewBudget,
      },
    };

    return {
      payload: truncatedPayload,
      truncated: true,
      originalSizeBytes: byteLength,
    };
  };

  const finalizeCodexTool = (toolState: CodexToolExecutionState | null, rawResult: any) => {
            if (!toolState) return;

            try {
              const timestampIso =
                toolState.completedAtIso || toolState.startedAtIso || new Date().toISOString();
              const safeTimestamp = timestampIso.replace(/:/g, '-').replace(/\./g, '-');
              const suffix = toolState.id.slice(-8);
              const fileName = `${safeTimestamp}_${suffix}.json`;
              const filePath = path.join(toolUseDir, fileName);
              toolState.fileName = fileName;
              toolState.filePath = filePath;

              processedToolFiles.set(fileName, Date.now());

              const normalizedResponse = normalizeCodexResponse(
                rawResult,
                Boolean(toolState.isError || rawResult?.isError)
              );
              ensureEmbeddedScreenshot(normalizedResponse);

              const responseMetadata =
                normalizedResponse && typeof normalizedResponse === 'object'
                  ? normalizedResponse.metadata || normalizedResponse._meta?.metadata
                  : undefined;

              const associatedSessionId =
                responseMetadata?.sessionId || toolState.arguments?.sessionId || actualSessionId;
              const associatedAgentId = responseMetadata?.agentId || toolState.arguments?.agentId;

              const toolData: {
                request: { toolName: string; arguments: Record<string, unknown> };
                response: any;
                isError: boolean;
                metadata: {
                  provider: typeof effectiveProvider;
                  callId: string;
                  startedAt?: string;
                  completedAt?: string;
                  sessionId: unknown;
                  agentId: unknown;
                  isExecuting?: boolean;
                };
              } = {
                request: {
                  toolName: toolState.toolName,
                  arguments: toolState.arguments,
                },
                response: normalizedResponse,
                isError: Boolean(toolState.isError || normalizedResponse.isError),
                metadata: {
                  provider: effectiveProvider,
                  callId: toolState.id,
                  startedAt: toolState.startedAtIso,
                  completedAt: toolState.completedAtIso,
                  sessionId: associatedSessionId,
                  agentId: associatedAgentId,
                  isExecuting: false,
                },
              };

              fs.writeFileSync(filePath, JSON.stringify(toolData, null, 2), 'utf-8');

              try {
                const toolLogEntry = {
                  role: 'tool',
                  tool_name: toolState.toolName,
                  tool_use_id: toolState.id,
                  content: normalizedResponse || '',
                  arguments: toolState.arguments,
                  is_error: Boolean(toolState.isError || normalizedResponse.isError),
                  timestamp: timestampIso,
                  metadata: {
                    provider: effectiveProvider,
                    mode: 'one-shot',
                    ...(associatedSessionId ? { sessionId: associatedSessionId } : {}),
                    ...(associatedAgentId ? { agentId: associatedAgentId } : {}),
                  },
                };
                fs.appendFileSync(
                  conversationLogPath,
                  JSON.stringify(toolLogEntry) + '\n',
                  'utf-8'
                );
              } catch (logError) {
                console.warn(
                  '⚠️ [ProviderInvocationRouter] Failed to log Codex tool execution:',
                  logError
                );
              }

              const completeEvent = {
                type: 'tool_complete',
                data: {
                  id: toolState.id,
                  toolName: toolState.toolName,
                  arguments: toolState.arguments,
                  timestamp: timestampIso,
                  result: normalizedResponse,
                  isError: Boolean(toolState.isError || normalizedResponse.isError),
                  filePath,
                  metadata: toolData.metadata,
                  fullToolData: toolData,
                },
              };

              safeWrite(completeEvent);

              if (completeEvent.data.isError) {
                const errorText =
                  extractToolErrorText(rawResult) ??
                  extractToolErrorText(completeEvent.data.result) ??
                  extractToolErrorText(toolState.resultLines?.join('\n') ?? undefined);

                safeWrite({
                  type: 'tool_error',
                  data: {
                    ...completeEvent.data,
                    error: errorText,
                    metadata: {
                      ...(completeEvent.data.metadata || {}),
                      isExecuting: false,
                    },
                  },
                });
              }
            } catch (error) {
              console.warn('⚠️ [One-shot] Failed to record Codex tool execution:', error);
            }
          };

          const processCodexOutputLine = (rawLine: string) => {
            if (!isCodexProvider) return;

            const trimmedLine = rawLine.trim();
            const sanitizedLine = stripAnsi(trimmedLine);
            if (!trimmedLine) {
              return;
            }

            const toolStartMatch = sanitizedLine.match(
              /^\[(.+?)\]\s+tool\s+([A-Za-z0-9_.-]+)\((.*)\)$/
            );
            if (toolStartMatch) {
              if (
                codexPendingTool &&
                codexPendingTool.collectingResult &&
                codexPendingTool.resultLines.length > 0
              ) {
                const pendingResult = safeParseJson(codexPendingTool.resultLines.join('\n'));
                finalizeCodexTool(
                  codexPendingTool,
                  pendingResult ?? codexPendingTool.resultLines.join('\n')
                );
              }

              let parsedArguments: Record<string, any> = {};
              if (toolStartMatch[3]) {
                try {
                  parsedArguments = JSON.parse(toolStartMatch[3]);
                } catch (parseError) {
                  console.warn('⚠️ [One-shot] Failed to parse Codex tool arguments:', parseError);
                }
              }

              const startedAtIso = parseCodexTimestamp(toolStartMatch[1]);

              codexPendingTool = {
                id: crypto.randomUUID(),
                toolName: toolStartMatch[2],
                arguments: parsedArguments,
                startedAtIso,
                completedAtIso: undefined,
                waitingForResult: false,
                collectingResult: false,
                resultLines: [],
                isError: false,
              };
              emitCodexToolStart(codexPendingTool);
              return;
            }

            if (codexPendingTool && !codexPendingTool.collectingResult) {
              const toolResultHeaderMatch = sanitizedLine.match(
                /^\[(.+?)\]\s+([A-Za-z0-9_.-]+)\((.*)\)\s+(success|error)[^:]*:/i
              );
              if (toolResultHeaderMatch && toolResultHeaderMatch[2] === codexPendingTool.toolName) {
                codexPendingTool.completedAtIso = parseCodexTimestamp(toolResultHeaderMatch[1]);
                codexPendingTool.isError = toolResultHeaderMatch[4].toLowerCase() !== 'success';
                codexPendingTool.waitingForResult = true;
                codexPendingTool.resultLines = [];
                return;
              }
            }

            if (codexPendingTool && codexPendingTool.waitingForResult) {
              codexPendingTool.waitingForResult = false;
              codexPendingTool.collectingResult = true;
              codexPendingTool.resultLines = sanitizedLine ? [sanitizedLine] : [];

              if (sanitizedLine.startsWith('{') || sanitizedLine.startsWith('[')) {
                const immediateParse = safeParseJson(sanitizedLine);
                if (immediateParse !== null) {
                  finalizeCodexTool(codexPendingTool, immediateParse);
                  codexPendingTool = null;
                }
              } else if (!trimmedLine) {
                finalizeCodexTool(codexPendingTool, {
                  content: [{ type: 'text', text: '' }],
                  isError: codexPendingTool.isError,
                });
                codexPendingTool = null;
              }
              return;
            }

            if (codexPendingTool && codexPendingTool.collectingResult) {
              if (sanitizedLine === '') {
                const textResult = codexPendingTool.resultLines.join('\n').trim();
                finalizeCodexTool(
                  codexPendingTool,
                  textResult || {
                    content: [{ type: 'text', text: '' }],
                    isError: codexPendingTool.isError,
                  }
                );
                codexPendingTool = null;
                return;
              }

              codexPendingTool.resultLines.push(sanitizedLine);
              const joined = codexPendingTool.resultLines.join('\n');
              const parsed = safeParseJson(joined);
              if (parsed !== null) {
                finalizeCodexTool(codexPendingTool, parsed);
                codexPendingTool = null;
              }
            }
          };

          const processCodexChunk = (chunk: string) => {
            if (!isCodexProvider) return;

            codexLineBuffer += chunk;
            let newlineIndex = codexLineBuffer.indexOf('\n');

            while (newlineIndex !== -1) {
              const line = codexLineBuffer.slice(0, newlineIndex);
              codexLineBuffer = codexLineBuffer.slice(newlineIndex + 1);
              processCodexOutputLine(line);
              newlineIndex = codexLineBuffer.indexOf('\n');
            }
          };

          // Stream stdout chunks in real-time
          // JSON line buffer for parsing NDJSON events
          let jsonLineBuffer = '';
          let awaitingJsonContinuation = false;

          // Stream stdout chunks in real-time (now parsing JSON events)
          const shouldEmitCodexOutput = (value: string) => Boolean(value.trim());

          // Buffer for accumulating plain text before sending to UI
          let plainTextBuffer = '';
          let plainTextTimestamp: Date | null = null;
          let plainTextTail = '';
          const codexDiagnosticFilter = createCodexDiagnosticFilter();

          const flushPlainTextBuffer = () => {
            if (isCodexProvider && !plainTextTail.includes('\n')) {
              const sanitizedTail = stripAnsi(plainTextTail.trim());
              if (sanitizedTail.length > 0 && codexDiagnosticFilter.shouldSkip(sanitizedTail)) {
                plainTextTail = '';
                return;
              }
            }

            const tailToFlush = plainTextTail.trimEnd();
            if (tailToFlush.length > 0) {
              if (!plainTextTimestamp) {
                plainTextTimestamp = new Date();
              }
              if (plainTextBuffer.length > 0) {
                plainTextBuffer += '\n';
              }
              plainTextBuffer += tailToFlush;
              assistantOutput += tailToFlush.endsWith('\n') ? tailToFlush : `${tailToFlush}\n`;
              plainTextTail = '';
            }

            if (plainTextBuffer.length > 0) {
              // Log to conversation.jsonl
              logAssistantMessage(plainTextBuffer);

              const timestamp = plainTextTimestamp || new Date();

              // Send as single message to UI
              safeWrite({
                type: 'message_added',
                message: {
                  role: 'assistant',
                  content: plainTextBuffer,
                  timestamp,
                },
              });

              plainTextBuffer = '';
              plainTextTimestamp = null;
            }
          };

          const handleStdoutChunk = (rawChunk: string) => {
            const strippedChunk = stripAnsi(rawChunk);

            const chunkWithoutCarriage = strippedChunk.replace(/\r/g, '');
            const trimmedChunk = chunkWithoutCarriage.trim();
            const containsJsonSyntax =
              trimmedChunk.startsWith('{') ||
              trimmedChunk.startsWith('[') ||
              trimmedChunk.includes('{"') ||
              trimmedChunk.includes('[{');
            const hasPendingJson = awaitingJsonContinuation || jsonLineBuffer.trim().length > 0;

            if (!hasPendingJson && trimmedChunk && !containsJsonSyntax) {
              plainTextTail += chunkWithoutCarriage;
              // Emit incremental chunk immediately for streaming feedback
              safeWrite({
                type: 'output',
                data: chunkWithoutCarriage,
              });
            }

            if (isCodexProvider) {
              processCodexChunk(strippedChunk);
            }

            if (!strippedChunk.trim()) {
              return;
            }

            // Add to line buffer
            jsonLineBuffer += strippedChunk;

            // Process complete JSON lines
            let newlineIndex = jsonLineBuffer.indexOf('\n');
            while (newlineIndex !== -1) {
              const rawLine = jsonLineBuffer.slice(0, newlineIndex);
              jsonLineBuffer = jsonLineBuffer.slice(newlineIndex + 1);

              const line = rawLine.trim();

              // Handle non-JSON lines (plain text output from Claude/Codex)
              if (!line.startsWith('{')) {
                if (line.length > 0) {
                  const normalizedLine = stripAnsi(line);

                  if (isCodexProvider && codexDiagnosticFilter.shouldSkip(normalizedLine)) {
                    const rawLineLength = rawLine.length;
                    const consumeLength = rawLineLength + 1;
                    if (consumeLength > 0) {
                      if (plainTextTail.length >= consumeLength) {
                        plainTextTail = plainTextTail.slice(consumeLength);
                      } else {
                        plainTextTail = '';
                      }
                    }

                    newlineIndex = jsonLineBuffer.indexOf('\n');
                    continue;
                  }

                  // Track timestamp of first line
                  if (!plainTextTimestamp) {
                    plainTextTimestamp = new Date();
                  }

                  // Accumulate plain text
                  if (plainTextBuffer.length > 0) {
                    plainTextBuffer += '\n';
                  }
                  plainTextBuffer += normalizedLine;

                  // Also accumulate in assistantOutput
                  assistantOutput += normalizedLine + '\n';
                }

                const rawLineLength = rawLine.length;
                const consumeLength = rawLineLength + 1; // include newline
                if (consumeLength > 0) {
                  if (plainTextTail.length >= consumeLength) {
                    plainTextTail = plainTextTail.slice(consumeLength);
                  } else {
                    plainTextTail = '';
                  }
                }

                newlineIndex = jsonLineBuffer.indexOf('\n');
                continue;
              }

              // When we hit a JSON line, flush any accumulated plain text first
              flushPlainTextBuffer();

              // Parse JSON event
              try {
                const event = JSON.parse(line);
                awaitingJsonContinuation = false;

                const streamResult = sessionOrchestratorService.handleStreamEvent(
                  effectiveProvider,
                  event,
                  {
                    sessionId: actualSessionId,
                    safeWrite,
                    logAssistantMessage,
                    appendAssistantOutput,
                  }
                );
                if (streamResult?.handled) {
                  if (streamResult.suppressDefault) {
                    newlineIndex = jsonLineBuffer.indexOf('\n');
                    continue;
                  }
                }

                if (
                  typeof event === 'object' &&
                  event !== null &&
                  event.type === 'message_delta' &&
                  event.delta &&
                  typeof event.delta === 'object' &&
                  event.delta.stop_reason === 'end_turn'
                ) {
                  flushPlainTextBuffer();

                  // Emit message_stream_end to signal the model finished generating
                  safeWrite({
                    type: 'message_stream_end',
                    timestamp: new Date(),
                    sessionId: actualSessionId,
                  });
                }

                if (isClaudeProvider) {
                  // Handle Claude JSON events
                  if (event.type === 'system' && event.subtype === 'init') {
                    // Session initialization (debug only, don't send to frontend)
                    verboseLog('✅ [Claude] Session init:', event.session_id);
                  } else if (event.type === 'assistant' && event.message?.content) {
                    // Process message content array
                    for (const content of event.message.content) {
                      if (content.type === 'tool_use') {
                        verboseLog(
                          `⏭️  [Claude] Ignoring provider-reported tool invocation ${content.name}`
                        );
                        continue;
                      } else if (content.type === 'text' && content.text) {
                        // Assistant text output - log immediately as separate message
                        logAssistantMessage(content.text);
                        assistantOutput += content.text;

                        // Send as message_added event (like Codex) to avoid concatenation
                        safeWrite({
                          type: 'message_added',
                          message: {
                            role: 'assistant',
                            content: content.text,
                            timestamp: new Date(),
                          },
                        });
                      }
                    }
                  } else if (event.type === 'user' && event.message?.content) {
                    // Handle user messages (which contain tool_result)
                    for (const content of event.message.content) {
                      if (content.type === 'tool_result') {
                        verboseLog(
                          `⏭️  [Claude] Ignoring provider-reported tool result for ${content.tool_use_id}`
                        );
                        continue;
                      }
                    }
                  } else if (event.type === 'result') {
                    // Final result with usage/cost
                    verboseLog('💰 [Claude] Cost:', event.total_cost_usd, 'Usage:', event.usage);
                  }
                } else if (isCodexProvider) {
                  // Handle Codex JSON events
                  if (event.type === 'session.created') {
                    verboseLog('✅ [Codex] Session created:', event.session_id);
                  } else if (event.type === 'item.completed' && event.item) {
                    const item = event.item;
                    const rawItemType =
                      (typeof item.item_type === 'string' ? item.item_type : undefined) ??
                      (typeof item.type === 'string' ? item.type : undefined) ??
                      '';
                    const normalizedItemType = rawItemType.toLowerCase();
                    verboseLog(
                      `🔍 [Codex] item.completed - item_type: ${rawItemType || 'undefined'}, keys: ${Object.keys(item).join(', ')}`
                    );

                    const isReasoning =
                      normalizedItemType === 'reasoning' ||
                      (typeof item.is_thinking === 'boolean' && item.is_thinking === true);
                    const isCommandExecution =
                      normalizedItemType === 'command_execution' ||
                      normalizedItemType === 'command_result' ||
                      normalizedItemType === 'command' ||
                      typeof item.command === 'string';
                    const isMcpToolExecution =
                      normalizedItemType === 'mcp_tool_execution' ||
                      normalizedItemType === 'mcp_tool' ||
                      typeof item.tool_name === 'string';
                    const isAssistantMessage =
                      normalizedItemType === 'assistant_message' ||
                      normalizedItemType === 'message' ||
                      (!isReasoning &&
                        !isCommandExecution &&
                        !isMcpToolExecution &&
                        typeof item.text === 'string');

                    const isFileChange =
                      normalizedItemType === 'file_change' ||
                      (Array.isArray(item.changes) && item.changes.length > 0);

                    if (isCommandExecution) {
                      const commandKey =
                        (typeof item.id === 'string' && item.id) ||
                        (typeof item.command === 'string' && item.command
                          ? `command:${item.command}`
                          : undefined) ||
                        crypto.randomUUID();

                      if (!blockedCommandIds.has(commandKey)) {
                        blockedCommandIds.add(commandKey);
                        handleBlockedCommandExecution({
                          toolId: commandKey,
                          commandText: typeof item.command === 'string' ? item.command : undefined,
                        });
                      }

                      continue;
                    }

                    if (isReasoning && item.text) {
                      // Reasoning/thinking output - log as assistant message
                      verboseLog('💭 [Codex] Reasoning:', item.text);
                      logAssistantMessage(item.text, {
                        metadata: { isReasoning: true },
                      });
                      assistantOutput += item.text + '\n\n';

                      // Send SSE event for this reasoning message as a separate message
                      safeWrite({
                        type: 'message_added',
                        message: {
                          role: 'assistant',
                          content: item.text,
                          timestamp: new Date(),
                        },
                      });
                    } else if (isMcpToolExecution) {
                      const toolId =
                        (typeof item.id === 'string' && item.id) || crypto.randomUUID();
                      const toolArguments = item.arguments || {};
                      const argumentsHash = computeArgumentsHash(toolArguments);

                      if (argumentsHash) {
                        const existingList = codexMcpToolIndex.get(argumentsHash);
                        if (existingList) {
                          const matchIndex = existingList.findIndex(
                            entry => entry.toolId === toolId
                          );
                          if (matchIndex !== -1) {
                            existingList.splice(matchIndex, 1);
                          }
                          if (existingList.length === 0) {
                            codexMcpToolIndex.delete(argumentsHash);
                          } else {
                            codexMcpToolIndex.set(argumentsHash, existingList);
                          }
                        }
                      }
                    } else if (isFileChange) {
                      const toolId =
                        (typeof item.id === 'string' && item.id) || crypto.randomUUID();
                      const timestamp = new Date();
                      const changes: Array<{
                        path?: string;
                        kind?: string;
                        status?: string;
                      }> = Array.isArray(item.changes) ? item.changes : [];

                      const summaryLines = changes.map(change => {
                        const changeRecord = change as Record<string, unknown>;
                        const kind =
                          (typeof changeRecord.kind === 'string' && changeRecord.kind) ||
                          (typeof changeRecord.status === 'string' && changeRecord.status) ||
                          'update';
                        const pathValue =
                          (typeof changeRecord.path === 'string' && changeRecord.path) ||
                          (typeof changeRecord.file === 'string' && changeRecord.file) ||
                          (typeof changeRecord.target === 'string' && changeRecord.target) ||
                          'unknown file';
                        const statusValue =
                          change.status && change.status !== kind ? ` (${change.status})` : '';
                        return `${kind}${statusValue}: ${pathValue}`;
                      });
                      const resultText =
                        summaryLines.length > 0
                          ? summaryLines.join('\n')
                          : typeof item.text === 'string'
                            ? item.text
                            : 'Files modified.';

                      const metadata: Record<string, unknown> = {
                        provider: effectiveProvider,
                        source: 'codex_file_change',
                        sessionId: actualSessionId,
                      };
                      metadata.isExecuting = false;

                      const argumentsPayload = {
                        changes: changes.map(raw => {
                          const change = raw as Record<string, unknown>;
                          return {
                            path:
                              (typeof change.path === 'string' && change.path) ||
                              (typeof change.file === 'string' && change.file) ||
                              (typeof change.target === 'string' && change.target) ||
                              undefined,
                            kind: typeof change.kind === 'string' ? change.kind : undefined,
                            status: typeof change.status === 'string' ? change.status : undefined,
                          };
                        }),
                      };

                      const existingIndex = toolExecutions.findIndex(
                        tool => typeof tool?.id === 'string' && tool.id === toolId
                      );

                      if (existingIndex === -1) {
                        toolExecutions.push({
                          id: toolId,
                          toolName: 'File Change',
                          arguments: argumentsPayload,
                          result: resultText,
                          isError: false,
                          timestamp,
                          metadata,
                          sessionId: actualSessionId,
                        });
                      } else {
                        toolExecutions[existingIndex] = {
                          ...toolExecutions[existingIndex],
                          toolName: 'File Change',
                          arguments: argumentsPayload,
                          result: resultText,
                          isError: false,
                          timestamp,
                          sessionId: actualSessionId,
                          metadata: {
                            ...(toolExecutions[existingIndex].metadata || {}),
                            ...metadata,
                          },
                        };
                      }

                      safeWrite({
                        type: 'tool_complete',
                        data: {
                          id: toolId,
                          toolName: 'File Change',
                          arguments: argumentsPayload,
                          result: resultText,
                          isError: false,
                          timestamp,
                          metadata,
                        },
                      });

                      // Log to conversation for history parity
                      try {
                        const toolLogEntry = {
                          role: 'tool',
                          tool_name: 'File Change',
                          tool_use_id: toolId,
                          content: resultText,
                          arguments: argumentsPayload,
                          is_error: false,
                          timestamp: timestamp.toISOString(),
                          metadata: {
                            provider: effectiveProvider,
                            mode: 'one-shot',
                          },
                        };
                        fs.appendFileSync(
                          conversationLogPath,
                          JSON.stringify(toolLogEntry) + '\n',
                          'utf-8'
                        );
                      } catch (error) {
                        console.warn(
                          '⚠️  [ProviderInvocationRouter] Failed to log file change execution:',
                          error
                        );
                      }
                    } else if (isAssistantMessage && item.text) {
                      // Assistant message - log immediately as separate message
                      logAssistantMessage(item.text);
                      assistantOutput += item.text;

                      // Send SSE event for final assistant message
                      safeWrite({
                        type: 'message_added',
                        message: {
                          role: 'assistant',
                          content: item.text,
                          timestamp: new Date(),
                        },
                      });
                    }
                  } else if (event.type === 'item.started' && event.item) {
                    // Tool execution started
                    const item = event.item;
                    const rawItemType =
                      (typeof item.item_type === 'string' ? item.item_type : undefined) ??
                      (typeof item.type === 'string' ? item.type : undefined) ??
                      '';
                    const normalizedItemType = rawItemType.toLowerCase();
                    const isCommandExecution =
                      normalizedItemType === 'command_execution' ||
                      normalizedItemType === 'command_result' ||
                      normalizedItemType === 'command' ||
                      typeof item.command === 'string';
                    const isMcpToolExecution =
                      normalizedItemType === 'mcp_tool_execution' ||
                      normalizedItemType === 'mcp_tool' ||
                      typeof item.tool_name === 'string';
                    const isFileChange =
                      normalizedItemType === 'file_change' ||
                      (Array.isArray(item.changes) && item.changes.length > 0);

                    if (isCommandExecution) {
                      const commandKey =
                        (typeof item.id === 'string' && item.id) ||
                        (typeof item.command === 'string' && item.command
                          ? `command:${item.command}`
                          : undefined) ||
                        crypto.randomUUID();

                      if (!blockedCommandIds.has(commandKey)) {
                        blockedCommandIds.add(commandKey);
                        handleBlockedCommandExecution({
                          toolId: commandKey,
                          commandText: typeof item.command === 'string' ? item.command : undefined,
                        });
                      }

                      continue;
                    }

                    if (isMcpToolExecution || isFileChange) {
                      const toolId =
                        (typeof item.id === 'string' && item.id) || crypto.randomUUID();
                      const toolName = isFileChange ? 'File Change' : item.tool_name || 'Unknown';
                      const toolArguments = isFileChange
                        ? {
                            changes: Array.isArray(item.changes)
                              ? item.changes.map((raw: unknown) => {
                                  const change = raw as Record<string, unknown>;
                                  return {
                                    path:
                                      (typeof change.path === 'string' && change.path) ||
                                      (typeof change.file === 'string' && change.file) ||
                                      (typeof change.target === 'string' && change.target) ||
                                      undefined,
                                    kind:
                                      (typeof change.kind === 'string' && change.kind) ||
                                      (typeof change.status === 'string' && change.status) ||
                                      undefined,
                                  };
                                })
                              : [],
                          }
                        : item.arguments || {};
                      const timestampIso =
                        (typeof item.created_at === 'string' && item.created_at) ||
                        new Date().toISOString();

                      const metadata: Record<string, unknown> = {
                        provider: effectiveProvider,
                        source: isFileChange
                          ? 'codex_file_change'
                          : isMcpToolExecution
                            ? 'codex_mcp'
                            : 'codex_command',
                        isExecuting: true,
                        sessionId: actualSessionId,
                      };

                      let argumentsHash: string | undefined;
                      if (isMcpToolExecution) {
                        argumentsHash = computeArgumentsHash(toolArguments);
                        if (argumentsHash) {
                          metadata.argumentsHash = argumentsHash;

                          const newEntry: CodexMcpToolStartInfo = {
                            toolId,
                            toolName,
                            argumentsHash,
                            startedAt: Date.now(),
                          };
                          const existingList = codexMcpToolIndex.get(argumentsHash);
                          if (existingList) {
                            existingList.push(newEntry);
                          } else {
                            codexMcpToolIndex.set(argumentsHash, [newEntry]);
                          }
                        }
                      }

                      const existingIndex = toolExecutions.findIndex(
                        tool => typeof tool?.id === 'string' && tool.id === toolId
                      );

                      if (existingIndex === -1) {
                        toolExecutions.push({
                          id: toolId,
                          toolName,
                          arguments: toolArguments,
                          result: null,
                          isError: false,
                          timestamp: new Date(timestampIso),
                          metadata,
                        });
                      } else {
                        toolExecutions[existingIndex] = {
                          ...toolExecutions[existingIndex],
                          toolName,
                          arguments: toolArguments,
                          result: null,
                          isError: false,
                          timestamp: new Date(timestampIso),
                          metadata: {
                            ...(toolExecutions[existingIndex].metadata || {}),
                            ...metadata,
                          },
                        };
                      }

                      safeWrite({
                        type: 'tool_start',
                        data: {
                          id: toolId,
                          toolName,
                          arguments: toolArguments,
                          timestamp: timestampIso,
                          metadata,
                        },
                      });
                    }
                  }
                }
              } catch (parseError) {
                if (parseError instanceof SyntaxError) {
                  // Likely incomplete JSON chunk; restore to buffer and wait for more data
                  jsonLineBuffer = rawLine + '\n' + jsonLineBuffer;
                  awaitingJsonContinuation = true;
                  break;
                }

                console.warn('⚠️ [JSON Parse Error]', line, parseError);
              }

              newlineIndex = jsonLineBuffer.indexOf('\n');
            }

            if (!jsonLineBuffer.trim().length) {
              awaitingJsonContinuation = false;
            }
          };

          verboseLog(
            `🎯 [ProviderInvocationRouter] About to attach stdout listener for ${effectiveProvider}`
          );
          invocationHandle.stdout.on('data', (data: string | Buffer) => {
            const chunk = data.toString().replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            appendProviderLog('stdout', chunk);
            const preview = chunk.length > 200 ? `${chunk.slice(0, 200)}…` : chunk;
            verboseLog(`[ProviderInvocationRouter][stdout:${effectiveProvider}]`, preview);
            handleStdoutChunk(chunk);

            // Handle backpressure: if response buffer is full, pause the stdout stream
            if (res.writableLength > 1024 * 1024) {
              // 1MB buffer threshold
              if (typeof (invocationHandle.stdout as any).pause === 'function') {
                (invocationHandle.stdout as any).pause();
                verboseLog('⏸️ [ProviderInvocationRouter] Paused stdout due to backpressure');

                // Resume when response drains
                const onDrain = () => {
                  if (typeof (invocationHandle.stdout as any).resume === 'function') {
                    (invocationHandle.stdout as any).resume();
                    verboseLog('▶️ [ProviderInvocationRouter] Resumed stdout after drain');
                  }
                  res.off('drain', onDrain);
                };
                res.once('drain', onDrain);
              }
            }
          });

          // Stream stderr chunks in real-time
          invocationHandle.stderr.on('data', (data: string | Buffer) => {
            const rawErrorChunk = data.toString().replace(/\r\n/g, '\n').replace(/\r/g, '\n');
            const chunk = stripAnsi(rawErrorChunk);
            appendProviderLog('stderr', rawErrorChunk);

            // JSON mode: stderr is only for debug logs, don't send to frontend
            // All important events (tool executions, output) come through stdout as JSON
            verboseLog(`⚠️ [stderr:${effectiveProvider}]`, chunk.replace(/\n/g, '\\n'));
          });

          // Clean up function for bypassPermissionsModeAccepted flag
          const cleanupBypassFlag = () => {
            if (effectiveProvider === 'claude') {
              try {
                const claudeConfigPath = path.join(os.homedir(), '.claude.json');
                if (fs.existsSync(claudeConfigPath)) {
                  const configContent = fs.readFileSync(claudeConfigPath, 'utf-8');
                  const config = JSON.parse(configContent);

                  if (config.projects?.[sessionPath]?.bypassPermissionsModeAccepted) {
                    delete config.projects[sessionPath].bypassPermissionsModeAccepted;
                    fs.writeFileSync(claudeConfigPath, JSON.stringify(config, null, 2), 'utf-8');
                    verboseLog('📄 Removed bypassPermissionsModeAccepted flag from ~/.claude.json');
                  }
                }
              } catch (error) {
                console.warn('⚠️  Failed to clean up bypassPermissionsModeAccepted flag:', error);
              }
            }
          };

          let resourcesCleaned = false;
          const cleanupResources = () => {
            if (resourcesCleaned) {
              return;
            }
            resourcesCleaned = true;

            if (!autoStartBrowserStream) {
              void stopBrowserStream('cleanup');
            }

            if (terminationTimeout) {
              clearTimeout(terminationTimeout);
              terminationTimeout = null;
            }

            invocationHandle.cleanup().catch(error => {
              console.warn(
                '⚠️ [ProviderInvocationRouter] Failed to run invocation cleanup:',
                error
              );
            });

            if (providerLogStream) {
              try {
                providerLogStream?.write(
                  `=== Codex invocation ended ${new Date().toISOString()} (exitCode=${childExitCode ?? 'unknown'}) ===\n`
                );
                providerLogStream?.end();
              } catch (error) {
                console.warn(
                  '⚠️ [ProviderInvocationRouter] Failed to close provider log stream:',
                  error
                );
              } finally {
                providerLogStream = null;
              }
            }

            if (watcher) {
              try {
                watcher.close();
                verboseLog('👀 [ProviderInvocationRouter] File watcher closed');
              } catch (error) {
                console.warn('⚠️ [ProviderInvocationRouter] Failed to close file watcher:', error);
              } finally {
                watcher = null;
              }
            }

            pendingToolFileTimers.forEach(timer => clearTimeout(timer));
            pendingToolFileTimers.clear();
            processedToolFiles.clear();

            cleanupBypassFlag();
          };

          // Handle completion
          invocationHandle.onExit(async (code: number | null, signal: NodeJS.Signals | null) => {
            // Flush any remaining plain text before processing exit
            flushPlainTextBuffer();

            // Keep all sessions in registry for replay purposes
            // Sessions should only be removed when user explicitly deletes them from history
            verboseLog(
              `✅ [ProviderInvocationRouter] Process exited, keeping session in registry: ${registryStreamId}`
            );

            childExitCode = code;
            childExitSignal = signal;

            const duration = Date.now() - startTime;

            if (isCodexProvider) {
              if (codexLineBuffer.trim()) {
                processCodexOutputLine(codexLineBuffer);
                codexLineBuffer = '';
              }

              if (codexPendingTool && codexPendingTool.resultLines.length > 0) {
                const parsed = safeParseJson(codexPendingTool.resultLines.join('\n'));
                finalizeCodexTool(
                  codexPendingTool,
                  parsed ?? codexPendingTool.resultLines.join('\n')
                );
                codexPendingTool = null;
              }
            }

            if (isClaudeProvider) {
              const snapshot = (pendingClaudeSnapshot || stripAnsi(claudeBuffer).trim()) ?? '';
              if (snapshot && snapshot !== lastClaudeThinkingSnapshot) {
                lastClaudeThinkingSnapshot = snapshot;
                safeWrite({
                  type: 'thinking_full_replace',
                  data: snapshot,
                  provider: effectiveProvider,
                });
              }
              pendingClaudeSnapshot = null;
              claudeBuffer = '';
            }

            cleanupResources();

            if (!agentRequestedStop) {
              sessionCompletionCause = sessionCompletionCause ?? 'provider_exit';
              console.warn(
                `⚠️ [ProviderInvocationRouter] Provider process for session ${actualSessionId} exited without session_stop (exitCode=${code}, signal=${signal})`
              );
            }

            if (finished) {
              return;
            }

            finished = true;

            const effectiveExitCode = childExitCode ?? code ?? 0;

            // Store completion details for checkAndSendComplete
            completionDetails = {
              exitCode: effectiveExitCode,
              duration,
            };

            verboseLog('\n========== ONE-SHOT TERMINAL OUTPUT END ==========');
            verboseLog(
              `✅ [ProviderInvocationRouter] Completed in ${duration}ms with exit code ${effectiveExitCode}`
            );

            let assistantResponse = assistantOutput;

            if (isCodexProvider) {
              const finalMessage = extractFinalCodexMessage(assistantOutput);
              if (finalMessage) {
                assistantResponse = finalMessage;
                const finalForEvent = stripAnsi(finalMessage).replace(/[\s\u00A0]+$/, '');
                if (finalForEvent.trim()) {
                  safeWrite({ type: 'output', data: `${finalForEvent}\n` });
                }
              }
            }

            if (isClaudeProvider && lastClaudeThinkingSnapshot) {
              assistantResponse = lastClaudeThinkingSnapshot;
              safeWrite({
                type: 'thinking_full_replace',
                data: lastClaudeThinkingSnapshot,
                provider: effectiveProvider,
              });
            }

            // Assistant messages are now logged immediately as they arrive (see logAssistantMessage)
            // Tool executions are now logged immediately when tool_result arrives (see tool_result handler)
            // No need for batch logging here

            // Check if there are pending approvals
            const pendingApprovals =
              toolApprovalService.listPendingApprovalsForSession(actualSessionId);
            const hasPendingApproval = pendingApprovals.length > 0;

            // NOTE: We no longer wait for app streams to send their first frame
            // Streams should continue independently after the LLM completes
            // This prevents auto-continue when the LLM asks a question and is waiting for user input

            if (hasPendingApproval) {
              // Keep SSE alive - session is paused for approval
              verboseLog('⏸️ [ProviderInvocationRouter] Session paused, keeping SSE alive:', {
                sessionId: actualSessionId,
                agentId,
                exitCode: effectiveExitCode,
                hasPendingApproval,
                pendingApprovals: pendingApprovals.map(p => ({
                  toolName: p.toolName,
                  toolExecutionId: p.toolExecutionId,
                })),
              });

            safeWrite({
              type: 'session_paused',
              sessionId: actualSessionId,
              agentId,
              exitCode: effectiveExitCode,
              duration,
              pendingApprovals: pendingApprovals.map(p => ({
                toolExecutionId: p.toolExecutionId,
                toolName: p.toolName,
              })),
            });

            // Keep SSE connection alive - don't call res.end()
            // Connection will stay open for approval events from MCP stdio server
            // checkAndSendSessionStop() will be called when approval completes
            resolve();
            return;
          }

          await checkAndSendSessionStop();

          resolve();
          });

          // Handle process errors
          invocationHandle.onError(async (error: Error) => {
            if (finished) {
              return;
            }

            finished = true;
            sessionCompletionCause = sessionCompletionCause ?? 'process_error';
            cleanupResources();

            console.error('❌ [ProviderInvocationRouter] Process error:', error);

            safeWrite({
              type: 'error',
              error: error.message,
            });

            if (!primaryResponseClosed && !res.writableEnded) {
              res.end();
            }

            startSessionReplayFinalization();

            completionDetails = completionDetails ?? {
              exitCode: -1,
              duration: Date.now() - startTime,
            };
            try {
              await checkAndSendSessionStop();
            } catch (stopError) {
              console.warn(
                '⚠️ [ProviderInvocationRouter] Failed to emit session_stop after process error:',
                stopError
              );
            }

            await finalizeQueuedMessage('failed');

            resolve();
          });
        };
      });
    } catch (error) {
      console.error('❌ [ProviderInvocationRouter] Handler error:', error);

      // Send error as SSE event
      if (!res.headersSent && !res.writableEnded) {
        try {
          res.write(
            `data: ${JSON.stringify({
              type: 'error',
              error: error instanceof Error ? error.message : 'Unknown error',
            })}\n\n`
          );
        } catch (writeError) {
          console.warn(
            '⚠️ [ProviderInvocationRouter] Failed to send SSE error during exception handling:',
            writeError
          );
        }
      }

      await finalizeQueuedMessage('failed');

      if (!res.writableEnded) {
        res.end();
      }
    }
  };

  return {
    handler: executeInvocationHandler,
    processQueuedMessages: maybeProcessQueuedMessages,
  };
};
