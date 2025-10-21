import { Request, Response } from 'express';

import { randomUUID } from 'crypto';

import { BaseRouter, type BaseRouterConfig } from '../utils/base-router';
import type { TerminalService } from '../services/core/terminal-service';

export interface TerminalStreamRouterDependencies {
  terminalService: TerminalService;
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
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    prefix: config?.prefix ?? 'terminal-stream',
    mode: config?.mode ?? 'both',
    baseURL: config?.baseURL,
    enableCSRF: config?.enableCSRF ?? false,
  });

  const { terminalService } = deps;

  baseRouter.registerRoute({
    path: '/:sessionId/stream',
    method: 'GET',
    streaming: true,
    handler: async (req: Request, res: Response) => {
      const { sessionId } = req.params;
      if (!sessionId) {
        res.write(toSSE({ type: 'exit', chunk: 'Session ID not provided.' }));
        res.end();
        return;
      }

      try {
        await terminalService.getOrCreateSession(sessionId, { headless: false });
      } catch (error) {
        res.write(
          toSSE({
            type: 'exit',
            chunk:
              error instanceof Error
                ? `Failed to open terminal session: ${error.message}`
                : 'Failed to open terminal session.',
          })
        );
        res.end();
        return;
      }

      const backlog = terminalService.getTerminalBacklog(sessionId);
      if (backlog && backlog.trim().length > 0) {
        res.write(toSSE({ type: 'init', chunk: backlog }));
      }

      const subscriberId = randomUUID();

      let heartbeat: NodeJS.Timeout | null = null;
      let unsubscribe: (() => void) | null = null;

      try {
        unsubscribe = terminalService.addStreamSubscriber(sessionId, chunk => {
          res.write(toSSE({ type: 'data', chunk }));
        });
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
        terminalService.resizeTerminal(sessionId, Math.max(2, Math.floor(cols)), Math.max(2, Math.floor(rows)));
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
