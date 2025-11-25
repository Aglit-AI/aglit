import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { container } from 'tsyringe';

import type { LiveStreamEvent } from '@aglit-ai/types/dist/live-stream-types';
import { AgentManagementService } from '../services/agent/agent-management-service';
import { ToolApprovalService } from '../services/agent/tool-approval-service';
import { ApiKeyService } from '../services/auth/api-key-service';
import { BrowserService } from '../services/core/browser-service';
import { DesktopCapturerService } from '../services/core/desktop-capturer-service';
import { DesktopService } from '../services/core/desktop-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { TerminalService } from '../services/core/terminal-service';
import { LiveStreamEventStore } from '../services/live-stream/live-stream-event-store';
import { StreamStateRepository } from '../services/live-stream/stream-state-repository';
import { LiveStreamControllerService } from '../services/live-stream/live-stream-controller-service';
import { createExecuteInvocationHandler } from '../services/provider/execute-invocation-handler';
import { SystemSettingsService } from '../services/system-settings-service';
import {
  SessionOrchestratorService,
  addSubscriber,
  emitEventToSession,
  getActiveProviderInvocations,
  waitForSessionCompletion,
  killProcessBySessionId,
  killProviderInvocation,
  removePersistedInvocationsForSession,
  removeSubscriber,
  setActiveSessionsChangeCallback,
  type ActiveSessionsChangeReason,
} from '../services/session/session-orchestrator-service';
import { SessionQueueService } from '../services/session/session-queue-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

export interface ProviderInvocationRouterDependencies {
  agentManagementService?: AgentManagementService;
  sessionOrchestratorService?: SessionOrchestratorService;
  liveStreamStateService?: StreamStateRepository;
  liveStreamControllerService?: LiveStreamControllerService;
  storageManager?: FileStorageManager;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  terminalService?: TerminalService;
  toolsProviderService?: any; // ToolsProviderService
  toolApprovalService?: ToolApprovalService;
}

export function createProviderInvocationRouter(
  deps: ProviderInvocationRouterDependencies,
  config: BaseRouterConfig
) {
  const baseRouter = new BaseRouter(config);

  const agentManagementService =
    deps.agentManagementService || container.resolve(AgentManagementService);
  const sessionOrchestratorService =
    deps.sessionOrchestratorService || container.resolve(SessionOrchestratorService);
  const liveStreamStateService =
    deps.liveStreamStateService || container.resolve(StreamStateRepository);
  const liveStreamControllerService =
    deps.liveStreamControllerService || container.resolve(LiveStreamControllerService);
  const storageManager =
    deps.storageManager || container.resolve<FileStorageManager>('StorageManager');
  const toolApprovalService = deps.toolApprovalService || container.resolve(ToolApprovalService);
  const toolsProviderService =
    deps.toolsProviderService ||
    (() => {
      try {
        return container.resolve('ToolsProviderService');
      } catch {
        return null;
      }
    })();
  let browserService = deps.browserService;
  if (!browserService) {
    try {
      browserService = container.resolve<BrowserService>('BrowserService');
    } catch (error) {
      try {
        browserService = container.resolve(BrowserService);
      } catch {
        browserService = undefined;
        console.warn(
          '⚠️ [ProviderInvocationRouter] BrowserService not available; screencast streaming disabled.'
        );
      }
    }
  }

  let terminalService = deps.terminalService;
  if (!terminalService) {
    try {
      terminalService = container.resolve<TerminalService>('TerminalService');
    } catch (error) {
      try {
        terminalService = container.resolve(TerminalService);
      } catch {
        terminalService = undefined;
        console.warn(
          '⚠️ [ProviderInvocationRouter] TerminalService not available; terminal stream finalization limited.'
        );
      }
    }
  }

  let desktopCapturerService: DesktopCapturerService | undefined;
  try {
    desktopCapturerService = container.resolve<DesktopCapturerService>('DesktopCapturerService');
  } catch (error) {
    try {
      desktopCapturerService = container.resolve(DesktopCapturerService);
    } catch {
      desktopCapturerService = undefined;
      console.warn(
        '⚠️ [ProviderInvocationRouter] DesktopCapturerService not available; desktop window streaming disabled.'
      );
    }
  }

  let desktopService = deps.desktopService;
  if (!desktopService) {
    try {
      desktopService = container.resolve<DesktopService>('DesktopService');
    } catch (error) {
      try {
        desktopService = container.resolve(DesktopService);
      } catch {
        try {
          desktopService = new DesktopService(
            storageManager,
            liveStreamControllerService,
            desktopCapturerService
          );
          container.registerInstance(DesktopService, desktopService);
          if (!container.isRegistered('DesktopService')) {
            container.registerInstance('DesktopService', desktopService);
          }
        } catch (serviceError) {
          desktopService = undefined;
          console.warn(
            '⚠️ [ProviderInvocationRouter] DesktopService not available; app recording finalization limited.',
            serviceError
          );
        }
      }
    }
  }

  const apiKeyService = container.resolve<ApiKeyService>('ApiKeyService');
  const liveStreamEventStore = container.resolve(LiveStreamEventStore);
  const sessionQueueService = container.resolve(SessionQueueService);
  const systemSettingsService = container.resolve(SystemSettingsService);

  const { handler: executeInvocationHandler, processQueuedMessages } =
    createExecuteInvocationHandler({
      agentManagementService,
      sessionOrchestratorService,
      storageManager,
      toolApprovalService,
      toolsProviderService,
      browserService,
      desktopService,
      terminalService,
      desktopCapturerService,
      apiKeyService,
      liveStreamStateService,
      liveStreamEventStore,
      sessionQueueService,
      systemSettingsService,
    });
  // Active sessions stream subscribers
  const activeSessionsStreamSubscribers = new Set<
    (sessions: any[], reason: ActiveSessionsChangeReason) => void
  >();

  const resolveAgentIdForSession = (
    sessionId: string,
    explicitAgentId: string | undefined,
    storageMgr: FileStorageManager | undefined
  ): string | null => {
    if (explicitAgentId && explicitAgentId.trim().length > 0) {
      return explicitAgentId.trim();
    }

    const active = getActiveProviderInvocations().find(
      snapshot => snapshot.sessionId === sessionId && typeof snapshot.agentId === 'string'
    );

    if (active?.agentId) {
      return active.agentId;
    }

    if (!storageMgr) {
      return null;
    }

    try {
      const agentsRoot = storageMgr.getFullFilePath(['agents'], { ensureParent: false });
      if (!fs.existsSync(agentsRoot)) {
        return null;
      }

      const candidateAgents = fs
        .readdirSync(agentsRoot)
        .filter(entry => entry && !entry.startsWith('.'));

      for (const candidate of candidateAgents) {
        const sessionDir = path.join(agentsRoot, candidate, 'sessions', sessionId);
        if (fs.existsSync(sessionDir)) {
          return candidate;
        }
      }
    } catch (error) {
      console.warn(
        `⚠️ [ProviderInvocationRouter] Failed to infer agent for session ${sessionId}:`,
        error
      );
    }

    return null;
  };

  // Helper to broadcast active sessions to all subscribers
  const broadcastActiveSessions = (reason: ActiveSessionsChangeReason = 'session-refresh') => {
    const sessions = getActiveProviderInvocations();
    verboseLog(
      `📡 [ActiveSessionsStream] Broadcasting to ${activeSessionsStreamSubscribers.size} subscribers, ${sessions.length} sessions`
    );
    for (const subscriber of activeSessionsStreamSubscribers) {
      try {
        subscriber(sessions, reason);
      } catch (error) {
        console.warn('⚠️ [ActiveSessionsStream] Failed to send to subscriber:', error);
      }
    }
  };

  // Set up callback to broadcast when active sessions change
  setActiveSessionsChangeCallback(broadcastActiveSessions);

  baseRouter.registerRoutes([
    {
      path: '/sessions/:sessionId/queue',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const { sessionId } = req.params ?? {};
        const agentIdParam = typeof req.query?.agentId === 'string' ? req.query.agentId : undefined;
        const agentId = agentIdParam?.trim();

        if (!sessionId || !agentId) {
          res.status(400).json({ success: false, error: 'sessionId and agentId are required' });
          return;
        }

        try {
          const items = await sessionQueueService.list(agentId, sessionId);
          const pendingCount = items.filter(item => item.status === 'pending').length;
          res.json({ success: true, queued: items, pendingCount });
        } catch (error: any) {
          console.error('❌ [ProviderInvocationRouter] Failed to retrieve queued messages:', error);
          res
            .status(500)
            .json({ success: false, error: error?.message || 'Failed to load queued messages' });
        }
      },
    },
    {
      path: '/sessions/:sessionId/queue',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const { sessionId } = req.params ?? {};
        const { agentId: rawAgentId, message, metadata } = req.body ?? {};
        const agentId = typeof rawAgentId === 'string' ? rawAgentId.trim() : '';

        if (!sessionId || !agentId) {
          res.status(400).json({ success: false, error: 'sessionId and agentId are required' });
          return;
        }

        if (typeof message !== 'string' || !message.trim()) {
          res.status(400).json({ success: false, error: 'Message must be a non-empty string' });
          return;
        }

        try {
          const { item, items } = await sessionQueueService.enqueue(
            agentId,
            sessionId,
            message,
            metadata
          );
          const pendingCount = items.filter(entry => entry.status === 'pending').length;

          emitEventToSession(sessionId, {
            type: 'queued_messages_updated',
            data: {
              pendingCount,
              items,
            },
          });

          res.json({ success: true, queued: item, pendingCount });

          void processQueuedMessages(agentId, sessionId, 'enqueue');
        } catch (error: any) {
          console.error('❌ [ProviderInvocationRouter] Failed to enqueue message:', error);
          res
            .status(500)
            .json({ success: false, error: error?.message || 'Failed to enqueue message' });
        }
      },
    },
    {
      path: '/active/stream',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        // BaseRouter already applies and flushes SSE headers, so simply start streaming payloads.
        verboseLog('✅ [ActiveSessionsStream] Client connected');

        // Get agent ID from header for remote chat mode filtering
        const filterAgentId = req.headers['x-aglit-agent-id'] as string | undefined;
        if (filterAgentId) {
          verboseLog(`🔍 [ActiveSessionsStream] Filtering sessions for agent: ${filterAgentId}`);
        }

        // Helper to safely write to the response with error handling and backpressure support
        const safeWrite = (data: string): boolean => {
          if (res.writableEnded) {
            return false;
          }
          try {
            const ok = res.write(data);
            if (!ok && req.socket) {
              req.socket.once('drain', () =>
                verboseLog('💧 [ActiveSessionsStream] Backpressure drained for client')
              );
            }
            return true;
          } catch (error) {
            console.error('❌ [ActiveSessionsStream] Write failed:', error);
            return false;
          }
        };

        // Send initial list of active sessions (filtered by agent if provided)
        let initialSessions = getActiveProviderInvocations();
        if (filterAgentId) {
          initialSessions = initialSessions.filter(s => s.agentId === filterAgentId);
        }
        safeWrite(`data: ${JSON.stringify({ type: 'sessions', sessions: initialSessions })}\n\n`);

        // Create subscriber for updates (also filtered)
        const subscriber = (sessions: any[], changeReason: ActiveSessionsChangeReason) => {
          if (res.writableEnded) {
            return;
          }
          const filteredSessions = filterAgentId
            ? sessions.filter(s => s.agentId === filterAgentId)
            : sessions;
          safeWrite(
            `data: ${JSON.stringify({ type: 'sessions', sessions: filteredSessions })}\n\n`
          );
          if (changeReason !== 'session-refresh') {
            safeWrite(
              `data: ${JSON.stringify({
                type: 'history_refresh',
                reason: changeReason,
              })}\n\n`
            );
          }
        };

        activeSessionsStreamSubscribers.add(subscriber);

        // Keep-alive mechanism to prevent Cloudflare 100-second timeout
        // Send SSE comment every 30 seconds to keep connection alive
        const keepAliveInterval = setInterval(() => {
          if (!res.writableEnded) {
            if (!safeWrite(': keep-alive\n\n')) {
              console.error('❌ [ActiveSessionsStream] Keep-alive write failed, disconnecting');
              clearInterval(keepAliveInterval);
              activeSessionsStreamSubscribers.delete(subscriber);
            } else {
              verboseLog('💓 [ActiveSessionsStream] Sent keep-alive');
            }
          } else {
            clearInterval(keepAliveInterval);
            activeSessionsStreamSubscribers.delete(subscriber);
          }
        }, 30000); // 30 seconds

        // Handle client disconnect
        req.on('close', () => {
          verboseLog('🔌 [ActiveSessionsStream] Client disconnected');
          clearInterval(keepAliveInterval);
          activeSessionsStreamSubscribers.delete(subscriber);
        });
      },
      streaming: true,
    },
    {
      path: '/sessions/:sessionId/events/stream',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        const { sessionId } = req.params;

        // Helper to safely write to the response with error handling and backpressure support
        const safeWrite = (data: string): boolean => {
          if (res.writableEnded) {
            return false;
          }
          try {
            const ok = res.write(data);
            if (!ok && req.socket) {
              req.socket.once('drain', () =>
                verboseLog(`💧 [SessionEventsStream] Backpressure drained for ${sessionId}`)
              );
            }
            return true;
          } catch (error) {
            console.error(`❌ [SessionEventsStream] Write failed for session ${sessionId}:`, error);
            return false;
          }
        };

        if (!sessionId) {
          // SSE headers are already set by BaseRouter, so use SSE format for errors
          safeWrite(
            `data: ${JSON.stringify({ type: 'error', error: 'Session ID is required' })}\n\n`
          );
          res.end();
          return;
        }

        // Find the active session
        const activeSessions = getActiveProviderInvocations();
        const session = activeSessions.find(s => s.sessionId === sessionId);

        if (!session) {
          // SSE headers are already set by BaseRouter, so use SSE format for errors
          safeWrite(
            `data: ${JSON.stringify({ type: 'error', error: `No active session found with ID: ${sessionId}` })}\n\n`
          );
          res.end();
          return;
        }

        // Note: BaseRouter already sets SSE headers for streaming: true endpoints
        const targetStreamId = session.streamId;

        console.log(
          `✅ [SessionEventsStream] Client connected to session: ${sessionId}, streamId: ${targetStreamId}`
        );
        verboseLog(`✅ [SessionEventsStream] Client connected to session: ${sessionId}`);

        // Track consecutive write failures
        let consecutiveWriteFailures = 0;
        const MAX_CONSECUTIVE_FAILURES = 3;

        const sessionEventSubscriber = (event: Record<string, unknown>) => {
          if (res.writableEnded) {
            return;
          }
          try {
            const payload = `data: ${JSON.stringify(event)}\n\n`;
            const ok = res.write(payload);
            if (!ok && req.socket) {
              req.socket.once('drain', () =>
                verboseLog(`💧 [SessionEventsStream] Backpressure drained for ${sessionId}`)
              );
            }
            consecutiveWriteFailures = 0;
          } catch (error) {
            consecutiveWriteFailures++;
            console.error(
              `❌ [SessionEventsStream] Write failed (${consecutiveWriteFailures}/${MAX_CONSECUTIVE_FAILURES}) for session ${sessionId}:`,
              error
            );
            if (consecutiveWriteFailures >= MAX_CONSECUTIVE_FAILURES) {
              console.error(
                `❌ [SessionEventsStream] Too many write failures, disconnecting session ${sessionId}`
              );
              handleDisconnect();
            }
          }
        };

        // Subscribe to the session's stream
        const subscribed = addSubscriber(targetStreamId, sessionEventSubscriber);
        if (!subscribed) {
          verboseLog(`⚠️ [SessionEventsStream] Failed to subscribe to stream: ${targetStreamId}`);
          safeWrite(
            `data: ${JSON.stringify({ type: 'error', error: 'Failed to subscribe to session events' })}\n\n`
          );
          res.end();
          return;
        }

        console.log(
          `✅ [SessionEventsStream] Subscribed to stream: ${targetStreamId} for session: ${sessionId}`
        );
        verboseLog(
          `✅ [SessionEventsStream] Subscribed to stream: ${targetStreamId} for session: ${sessionId}`
        );

        // Send acknowledgment
        sessionEventSubscriber({ type: 'connected', sessionId, streamId: targetStreamId });

        // Handle client disconnect
        let clientDisconnected = false;
        function handleDisconnect() {
          if (clientDisconnected) return;
          clientDisconnected = true;
          verboseLog(`🔌 [SessionEventsStream] Client disconnected from session: ${sessionId}`);
          removeSubscriber(targetStreamId, sessionEventSubscriber);
        }

        req.on('close', handleDisconnect);
        req.on('aborted', handleDisconnect);
        res.on('close', handleDisconnect);
      },
      streaming: true,
    },
    {
      path: '/:agentId/stream',
      method: 'POST',
      handler: executeInvocationHandler,
      streaming: true,
    },
    {
      path: '/streams/:streamId/cancel',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const { streamId } = req.params ?? {};
        if (!streamId) {
          res.status(400).json({ success: false, error: 'Stream ID is required' });
          return;
        }

        const killed = killProviderInvocation(streamId, 'SIGTERM');
        res.json({ success: killed });
      },
    },
    {
      path: '/sessions/:sessionId/cancel',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const { sessionId } = req.params ?? {};
        if (!sessionId) {
          res.status(400).json({ success: false, error: 'Session ID is required' });
          return;
        }

        const agentIdParam =
          typeof req.query?.agentId === 'string' ? (req.query.agentId as string).trim() : undefined;

        const resolvedAgentId = resolveAgentIdForSession(sessionId, agentIdParam, storageManager);

        // Finalize BEFORE killing to ensure backlog/frames are captured while sessions are still active
        try {
          await liveStreamControllerService.finalizeSessionBeforeCancel({
            sessionId,
            agentId: resolvedAgentId ?? undefined,
            browserService,
            desktopService,
            desktopCapturerService,
            terminalService,
            storageManager,
          });
        } catch (error) {
          console.warn(
            `⚠️ [ProviderInvocationRouter] Failed to finalize session ${sessionId} before cancel:`,
            error
          );
        }

        const killed = killProcessBySessionId(sessionId, 'SIGTERM');
        const cancelledTools = agentManagementService.cancelActiveToolExecutions(
          sessionId,
          'Tool execution cancelled due to session stop'
        );
        if (cancelledTools > 0) {
          console.log(
            `🛑 [ProviderInvocationRouter] Cancelled ${cancelledTools} active tool execution(s) for session ${sessionId}`
          );
        }

        const waitForExitPromise = (async () => {
          try {
            const finished = await waitForSessionCompletion(sessionId, 10000);
            if (!finished) {
              console.warn(
                `⚠️ [ProviderInvocationRouter] Session ${sessionId} still active after SIGTERM; forcing SIGKILL`
              );
              killProcessBySessionId(sessionId, 'SIGKILL');
              await waitForSessionCompletion(sessionId, 2000);
            }
          } catch (waitError) {
            console.warn(
              `⚠️ [ProviderInvocationRouter] Failed while waiting for session ${sessionId} to exit:`,
              waitError
            );
          }
        })();

        res.json({ success: true, wasRunning: killed, agentId: resolvedAgentId ?? null });

        setImmediate(async () => {
          await waitForExitPromise;
          const stopTimestamp = Date.now();
          const resolvedStopAgentId = resolvedAgentId ?? agentIdParam ?? undefined;

          if (resolvedStopAgentId) {
            const stopEvent: LiveStreamEvent = {
              type: 'session_stop',
              streamId: sessionId,
              streamName: 'Session',
              status: 'ended',
              timestamp: stopTimestamp,
            };
            void liveStreamEventStore
              .appendEvent(resolvedStopAgentId, sessionId, stopEvent)
              .catch(error => {
                console.warn(
                  `⚠️ [ProviderInvocationRouter] Failed to record session_stop event for ${sessionId}:`,
                  error
                );
              });
          }

          emitEventToSession(sessionId, {
            type: 'session_stop',
            status: killed ? 'stopped' : 'not_running',
            reason: killed ? 'cancelled' : 'not_running',
            timestamp: new Date(stopTimestamp).toISOString(),
            agentId: resolvedStopAgentId ?? null,
            sessionId,
          });

          try {
            removePersistedInvocationsForSession(sessionId);
            console.log(
              `✅ [ProviderInvocationRouter] Session ${sessionId} stopped and finalized for replay`
            );
          } catch (cleanupError) {
            console.warn(
              `⚠️ [ProviderInvocationRouter] Failed to remove invocation state for ${sessionId}:`,
              cleanupError
            );
          }
        });
      },
    },
  ]);

  return baseRouter.getRouter();
}
