import { Request, Response } from 'express';

import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';
import type { TerminalService } from '../services/core/terminal-service';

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
    path: '/:sessionId/stream',
    method: 'GET',
    streaming: true,
    handler: async (req: Request, res: Response) => {
      const { sessionId } = req.params;
      const agentIdQuery =
        typeof req.query.agentId === 'string' ? (req.query.agentId as string) : undefined;
      if (verboseLogging) {
        console.log('[TerminalStreamRouter] Incoming stream request', {
          sessionId,
          agentId: agentIdQuery ?? null,
          hasCookies: Boolean(req.headers.cookie),
          userAgent: req.headers['user-agent'],
        });
      }
      if (!sessionId) {
        res.write(toSSE({ type: 'exit', chunk: 'Session ID not provided.' }));
        res.end();
        return;
      }

      const timingStart = Date.now();

      let backlog = '';
      try {
        backlog = await terminalService.getTerminalBacklogSnapshot(sessionId, agentIdQuery);
      } catch (error) {
        console.warn('⚠️ [TerminalStreamRouter] Unable to load terminal backlog:', error);
      }

      let hasLiveSession = terminalService.hasLiveSession(sessionId);

      // Auto-recover inactive sessions by creating a new PTY (optional)
      if (!hasLiveSession && autoRecoveryEnabled) {
        if (verboseLogging) {
          console.log(
            `🔄 [TerminalStreamRouter] Session ${sessionId} inactive, attempting auto-recovery`
          );
        }
        try {
          await terminalService.getOrCreateSession(sessionId);
          hasLiveSession = terminalService.hasLiveSession(sessionId);
          if (verboseLogging) {
            console.log(
              `✅ [TerminalStreamRouter] Auto-recovery ${hasLiveSession ? 'succeeded' : 'failed'} for session ${sessionId}`
            );
          }
        } catch (error) {
          console.warn('⚠️ [TerminalStreamRouter] Failed to auto-recover terminal session:', error);
        }
      } else if (hasLiveSession) {
        try {
          await terminalService.getOrCreateSession(sessionId);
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
          unsubscribe = terminalService.addStreamSubscriber(sessionId, chunk => {
            res.write(toSSE({ type: 'data', chunk }));
          });
          if (verboseLogging) {
            console.log('[TerminalStreamRouter] Live session subscription established', {
              sessionId,
              agentId: agentIdQuery ?? null,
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
        console.warn('[TerminalStreamRouter] No live session available for terminal stream', {
          sessionId,
          agentId: agentIdQuery ?? null,
        });
        res.write(
          toSSE({
            type: 'exit',
            chunk:
              backlog && backlog.length > 0
                ? 'Terminal session ended and could not be recovered.'
                : 'Terminal session inactive and could not be recovered.',
          })
        );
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
            sessionId,
            agentId: agentIdQuery ?? null,
            durationMs: Date.now() - timingStart,
          });
        }
      };

      req.on('close', cleanup);
      req.on('aborted', cleanup);
    },
  });

  baseRouter.registerRoute({
    path: '/:sessionId/input',
    method: 'POST',
    handler: async (req: Request, res: Response) => {
      const { sessionId } = req.params;
      const { data } = req.body ?? {};

      if (!sessionId) {
        res.status(400).json({ error: 'session_id_missing' });
        return;
      }
      if (typeof data !== 'string') {
        res.status(400).json({ error: 'input_missing', message: 'No input provided' });
        return;
      }

      try {
        terminalService.writeToTerminal(sessionId, data);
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
    path: '/:sessionId/resize',
    method: 'POST',
    handler: async (req: Request, res: Response) => {
      const { sessionId } = req.params;
      const { cols, rows } = req.body ?? {};

      if (!sessionId) {
        res.status(400).json({ error: 'session_id_missing' });
        return;
      }
      if (typeof cols !== 'number' || typeof rows !== 'number') {
        res.status(400).json({ error: 'invalid_dimensions' });
        return;
      }

      try {
        terminalService.resizeTerminal(
          sessionId,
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
