import { Request, Response } from 'express';

import type { TerminalService } from '../services/core/terminal-service';
import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';

export interface TerminalStreamRouterDependencies {
  terminalService: TerminalService;
}

export interface TerminalStreamRouterConfig extends BaseRouterConfig {
  enableAutoRecovery?: boolean;
  verboseLogging?: boolean;
}

interface StreamPayload {
  type: 'init' | 'data' | 'exit';
  chunk?: string;
}

const toSSE = (payload: StreamPayload): string => {
  return `data: ${JSON.stringify(payload)}\n\n`;
};

export function createTerminalStreamRouter(
  deps: TerminalStreamRouterDependencies,
  config?: TerminalStreamRouterConfig
) {
  const baseRouter = new BaseRouter({
    prefix: config?.prefix ?? 'terminal-stream',
    mode: config?.mode ?? 'both',
    baseURL: config?.baseURL,
    enableCSRF: config?.enableCSRF ?? false,
  });

  const { terminalService } = deps;
  const autoRecoveryEnabled = config?.enableAutoRecovery !== false;
  const verboseLogging = config?.verboseLogging === true;

  baseRouter.registerRoute({
    path: '/:terminalId/stream',
    method: 'GET',
    streaming: true,
    handler: async (req: Request, res: Response) => {
      const { terminalId } = req.params;
      const sessionIdParam =
        typeof req.query.sessionId === 'string' ? (req.query.sessionId as string) : undefined;
      let agentIdQuery =
        typeof req.query.agentId === 'string' ? (req.query.agentId as string) : undefined;
      if (!agentIdQuery || agentIdQuery.trim().length === 0) {
        const headerAgent = req.headers['x-aglit-agent-id'];
        if (typeof headerAgent === 'string' && headerAgent.trim().length > 0) {
          agentIdQuery = headerAgent.trim();
        }
      }
      const normalizedAgentId = agentIdQuery?.trim() ?? '';
      if (verboseLogging) {
        console.log('[TerminalStreamRouter] Incoming stream request', {
          terminalId,
          sessionId: sessionIdParam ?? null,
          agentId: normalizedAgentId || null,
          agentIdFromQuery: typeof req.query.agentId === 'string' ? req.query.agentId : null,
          agentIdFromHeader: typeof req.headers['x-aglit-agent-id'] === 'string' ? req.headers['x-aglit-agent-id'] : null,
          hasCookies: Boolean(req.headers.cookie),
          userAgent: req.headers['user-agent'],
        });
      }
      if (!terminalId) {
        res.write(toSSE({ type: 'exit', chunk: 'Terminal ID not provided.' }));
        res.end();
        return;
      }

      let resolvedSessionId =
        sessionIdParam && sessionIdParam.trim().length > 0
          ? sessionIdParam.trim()
          : undefined;

      if (!resolvedSessionId) {
        resolvedSessionId =
          terminalService.getRegisteredSessionIdForTerminal(terminalId) ??
          terminalService.getSession(terminalId)?.sessionId ??
          terminalId;
      }

      const timingStart = Date.now();

      let backlog = '';
      try {
        backlog = await terminalService.getTerminalBacklogSnapshot(
          terminalId,
          resolvedSessionId,
          normalizedAgentId
        );
      } catch (error) {
        console.warn('⚠️ [TerminalStreamRouter] Unable to load terminal backlog:', error);
      }
      let hasLiveSession = terminalService.hasLiveSession(terminalId);

      // Auto-recover inactive sessions by creating a new PTY (optional)
      if (!hasLiveSession && autoRecoveryEnabled && normalizedAgentId) {
        if (verboseLogging) {
          console.log(
            `🔄 [TerminalStreamRouter] Terminal ${terminalId} inactive, attempting auto-recovery`
          );
        }
        try {
          await terminalService.getOrCreateSession(
            resolvedSessionId,
            { terminalId },
            normalizedAgentId
          );
          hasLiveSession = terminalService.hasLiveSession(terminalId);
          if (verboseLogging) {
            console.log(
              `✅ [TerminalStreamRouter] Auto-recovery ${hasLiveSession ? 'succeeded' : 'failed'} for terminal ${terminalId}`
            );
          }
        } catch (error) {
          console.warn('⚠️ [TerminalStreamRouter] Failed to auto-recover terminal session:', error);
        }
      } else if (hasLiveSession && normalizedAgentId) {
        try {
          await terminalService.getOrCreateSession(
            resolvedSessionId,
            { terminalId },
            normalizedAgentId
          );
        } catch (error) {
          console.warn(
            '⚠️ [TerminalStreamRouter] Failed to ensure interactive terminal session:',
            error
          );
        }
      }

      if (backlog && backlog.trim().length > 0) {
        res.write(toSSE({ type: 'init', chunk: backlog }));
      }

      let heartbeat: NodeJS.Timeout | null = null;
      let unsubscribe: (() => void) | null = null;

      if (hasLiveSession) {
        try {
          unsubscribe = terminalService.addStreamSubscriber(
            terminalId,
            resolvedSessionId,
            chunk => {
              res.write(toSSE({ type: 'data', chunk }));
            },
            { replayBacklog: false }
          );
          if (verboseLogging) {
            console.log('[TerminalStreamRouter] Live session subscription established', {
              terminalId,
              sessionId: resolvedSessionId,
          agentId: normalizedAgentId ?? null,
        });
      }
        } catch (error) {
          res.write(
            toSSE({
              type: 'exit',
              chunk:
                error instanceof Error
                  ? error.message
                  : 'Interactive terminal stream is not available for this session.',
            })
          );
          res.end();
          return;
        }
      } else {
        // After auto-recovery attempt, if still no live session, notify client
        // Only log warning if we expected a live session (i.e., agentId exists)
        if (normalizedAgentId) {
          console.warn('[TerminalStreamRouter] No live session available for terminal stream', {
            terminalId,
            sessionId: resolvedSessionId,
            agentId: normalizedAgentId,
          });
        }
        const exitPayload: StreamPayload =
          backlog && backlog.length > 0
            ? {
                type: 'exit',
                chunk: 'Terminal session ended.',
              }
            : { type: 'exit' };
        res.write(toSSE(exitPayload));
        res.end();
        return;
      }

      heartbeat = setInterval(() => {
        res.write(':\n\n');
      }, 15000);

      const cleanup = () => {
        if (heartbeat) {
          clearInterval(heartbeat);
        }
        if (unsubscribe) {
          unsubscribe();
        }
        res.end();
        if (verboseLogging) {
          console.log('[TerminalStreamRouter] Stream closed', {
            terminalId,
            sessionId: resolvedSessionId,
            agentId: normalizedAgentId || null,
            durationMs: Date.now() - timingStart,
          });
        }
      };

      req.on('close', cleanup);
      req.on('aborted', cleanup);
    },
  });

  baseRouter.registerRoute({
    path: '/:terminalId/input',
    method: 'POST',
    handler: async (req: Request, res: Response) => {
      const { terminalId } = req.params;
      const { data } = req.body ?? {};

      if (!terminalId) {
        res.status(400).json({ error: 'session_id_missing' });
        return;
      }
      if (typeof data !== 'string') {
        res.status(400).json({ error: 'input_missing', message: 'No input provided' });
        return;
      }

      try {
        terminalService.writeToTerminal(terminalId, data);
        res.status(204).end();
      } catch (error) {
        res.status(500).json({
          error: 'terminal_write_failed',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
  });

  baseRouter.registerRoute({
    path: '/:terminalId/resize',
    method: 'POST',
    handler: async (req: Request, res: Response) => {
      const { terminalId } = req.params;
      const { cols, rows } = req.body ?? {};

      if (!terminalId) {
        res.status(400).json({ error: 'session_id_missing' });
        return;
      }
      if (typeof cols !== 'number' || typeof rows !== 'number') {
        res.status(400).json({ error: 'invalid_dimensions' });
        return;
      }

      try {
        terminalService.resizeTerminal(
          terminalId,
          Math.max(2, Math.floor(cols)),
          Math.max(2, Math.floor(rows))
        );
        res.status(204).end();
      } catch (error) {
        res.status(500).json({
          error: 'terminal_resize_failed',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    },
  });

  return baseRouter.getRouter();
}
