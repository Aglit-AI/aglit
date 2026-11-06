import { requireTerminalOperation } from '../middleware/terminal-operation-admission';
import { Request, Response } from 'express';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { TerminalService } from '../services/core/terminal/terminal-automation-service';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import {
  applyRemoteSseHeaders,
  writeRemoteSseData,
  writeRemoteSsePadding,
} from './remote-access-sse';

export interface TerminalSessionsRouterDependencies {
  terminalService: TerminalService;
}

export function createTerminalSessionsRouter(
  deps: TerminalSessionsRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'terminal/sessions',
  });

  // The enhancement HTTP executor had no generated contract or active callers.
  // Keep a metadata-free tombstone for old clients; it must never mint an actor,
  // wildcard security profile, process environment, or native approval receipt.
  const retiredEnhancementHandler = async (_req: Request, res: Response) => {
    res.status(410).json({
      error: 'terminal_http_lifecycle_retired',
      message: 'Manage terminal lifecycle and commands through the authenticated tool registry.',
    });
  };

  // SSE stream for terminal output - single source of truth
  // If PTY is alive: sends backlog + streams live chunks
  // If PTY is dead: sends persisted history as single chunk then closes
  const streamOutputHandler = async (req: Request, res: Response) => {
    const { windowId } = req.params;
    const remoteReq = req as RemoteAccessRequest;

    if (!windowId) {
      res.status(400).json({ error: 'windowId is required' });
      return;
    }

    let receipt;
    try { receipt = requireTerminalOperation(req, deps.terminalService, windowId, 'stream'); }
    catch { res.status(403).json({ error: 'terminal_scope_denied' }); return; }

    // Check if this is a live session
    let session = deps.terminalService.getSession(windowId);
    let isLive = session ? deps.terminalService.hasLiveSession(windowId) : false;
    if (session && !isLive) {
      deps.terminalService.ensureInteractivePty(windowId);
      session = deps.terminalService.getSession(windowId);
      isLive = session ? deps.terminalService.hasLiveSession(windowId) : false;
    }

    // Set up SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    applyRemoteSseHeaders(remoteReq, res);
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    // Send an SSE comment large enough to push the stream through buffering proxies.
    writeRemoteSsePadding(remoteReq, res);

    // Send initial status
    writeRemoteSseData(remoteReq, res, {
      type: 'status',
      status: isLive ? 'live' : 'replay',
      windowId,
    });

    let unsubscribe: (() => void) | null = null;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    };

    req.on('close', cleanup);
    req.on('error', cleanup);

    // Subscribe to terminal output
    // This handles both live (PTY alive) and replay (PTY dead) cases
    unsubscribe = deps.terminalService.addStreamSubscriber(
      windowId,
      receipt.sessionId,
      payload => {
        if (closed || res.writableEnded) {
          cleanup();
          return;
        }

        try {
          writeRemoteSseData(remoteReq, res, {
            type: 'output',
            content: payload.rawChunk ?? payload.chunk,
            sequence: payload.sequence,
          });
        } catch (error) {
          console.warn('[TerminalSessionsRouter] Failed to write SSE chunk:', error);
          cleanup();
        }
      },
      { replayBacklog: true }
    );

    // For dead sessions, close after sending the replay
    if (!isLive) {
      // Give time for the async history load to complete
      setTimeout(() => {
        if (!closed && !res.writableEnded) {
          writeRemoteSseData(remoteReq, res, {
            type: 'ended',
            reason: 'session_inactive',
          });
          res.end();
          cleanup();
        }
      }, 500);
    }
  };

  const sendInputHandler = async (req: Request, res: Response) => {
    try {
      const { windowId } = req.params;
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).some(key => !['input','data','waitForOutput','employeeId','sessionId','deviceId'].includes(key)) ||
          (body.input !== undefined && body.data !== undefined) ||
          (body.input !== undefined && typeof body.input !== 'string') || (body.data !== undefined && typeof body.data !== 'string') ||
          (body.waitForOutput !== undefined && typeof body.waitForOutput !== 'boolean') ||
          ['employeeId','sessionId','deviceId'].some(key => body[key] !== undefined && (typeof body[key] !== 'string' || !body[key].trim()))) return res.status(400).json({ error: 'Invalid terminal input body' });
      const rawInput = body.input ?? body.data;
      const input = typeof rawInput === 'string' ? rawInput : null;

      if (!windowId) {
        return res.status(400).json({ error: 'windowId is required' });
      }
      if (input === null) {
        return res.status(400).json({ error: 'input is required' });
      }

      let receipt;
      try { receipt = requireTerminalOperation(req, deps.terminalService, windowId, 'input'); }
      catch { return res.status(403).json({ error: 'terminal_scope_denied' }); }
      const session = deps.terminalService.getSession(windowId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      const result = await deps.terminalService.sendInput(
        windowId,
        input,
        req.body?.waitForOutput === true,
        receipt.sessionId
      );
      return res.json({ success: true, windowId, ...result });
    } catch (error) {
      console.error('Send terminal input error:', error);
      return res.status(500).json({
        error: 'Failed to send terminal input',
        details: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  const resizeSessionHandler = async (req: Request, res: Response) => {
    try {
      const { windowId } = req.params;
      const body = req.body;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['cols','rows','employeeId','sessionId','deviceId'].includes(key)) ||
          ['employeeId','sessionId','deviceId'].some(key => body[key] !== undefined && (typeof body[key] !== 'string' || !body[key].trim()))) return res.status(400).json({ error: 'Invalid terminal resize body' });
      const cols = body.cols;
      const rows = body.rows;

      if (!windowId) {
        return res.status(400).json({ error: 'windowId is required' });
      }
      if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols <= 0 || rows <= 0 || cols > 1000 || rows > 1000) {
        return res.status(400).json({ error: 'Valid cols and rows are required' });
      }

      try { requireTerminalOperation(req, deps.terminalService, windowId, 'resize'); }
      catch { return res.status(403).json({ error: 'terminal_scope_denied' }); }
      const session = deps.terminalService.getSession(windowId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      deps.terminalService.resizeTerminal(windowId, cols, rows);
      return res.json({ success: true, windowId, cols: Math.floor(cols), rows: Math.floor(rows) });
    } catch (error) {
      console.error('Resize terminal session error:', error);
      return res.status(500).json({
        error: 'Failed to resize terminal session',
        details: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  // Register routes
  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: retiredEnhancementHandler,
    },
    {
      path: '/',
      method: 'POST',
      handler: retiredEnhancementHandler,
    },
    {
      path: '/:sessionId',
      method: 'GET',
      handler: retiredEnhancementHandler,
    },
    {
      path: '/:sessionId/execute',
      method: 'POST',
      handler: retiredEnhancementHandler,
    },
    // NOTE: /:sessionId/history route removed - use /:windowId/stream with replay instead
    {
      path: '/:sessionId',
      method: 'DELETE',
      handler: retiredEnhancementHandler,
    },
    {
      path: '/:sessionId/open-window',
      method: 'POST',
      handler: retiredEnhancementHandler,
    },
    {
      path: '/:windowId/stream',
      method: 'POST',
      handler: streamOutputHandler,
    },
    {
      path: '/:windowId/stream',
      method: 'GET',
      handler: streamOutputHandler,
    },
    {
      path: '/:windowId/input',
      method: 'POST',
      handler: sendInputHandler,
    },
    {
      path: '/:windowId/resize',
      method: 'POST',
      handler: resizeSessionHandler,
    },
  ]);

  return baseRouter.getRouter();
}
