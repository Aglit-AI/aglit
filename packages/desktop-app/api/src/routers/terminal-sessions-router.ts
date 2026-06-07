import { Request, Response } from 'express';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import {
  TerminalService,
  TerminalSecurityOptions,
} from '../services/core/terminal/terminal-automation-service';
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

  // Create a new terminal session
  const createSessionHandler = async (req: Request, res: Response) => {
    try {
      const { name, command, args, cwd, oneShot, mode, agentId } = req.body;
      const oneShotMode =
        oneShot === true || mode === 'oneshot' || mode === 'one-shot' || mode === 'oneShot';

      if (!command) {
        return res.status(400).json({ error: 'Command is required' });
      }

      console.log(`🚀 [TerminalSessionsRouter] Creating terminal session: ${name || 'Unnamed'}`);
      console.log(`📝 [TerminalSessionsRouter] Command: ${command}`);
      console.log(`📁 [TerminalSessionsRouter] Working directory: ${cwd || process.cwd()}`);
      console.log(
        `🎯 [TerminalSessionsRouter] One-shot mode: ${oneShotMode ? 'enabled' : 'disabled'}`
      );

      // Generate unique session ID
      const sessionId = deps.terminalService.generateSessionId();

      // Build command with args
      let fullCommand = command;
      if (args && Array.isArray(args) && args.length > 0) {
        // Escape arguments properly
        const escapedArgs = args.map(arg => {
          if (typeof arg !== 'string') return String(arg);

          // If arg contains spaces or special characters, quote it
          if (arg.includes(' ') || arg.includes('"') || arg.includes("'") || arg.includes('$')) {
            return `"${arg.replace(/"/g, '\\"')}"`;
          }
          return arg;
        });
        fullCommand = `${command} ${escapedArgs.join(' ')}`;
      }

      console.log(`🔧 [TerminalSessionsRouter] Full command: ${fullCommand}`);

      // Set up terminal options
      const options: TerminalSecurityOptions = {
        windowId: sessionId,
        workingDirectory: cwd || process.cwd(),
        allowedCommands: ['*'], // Allow all commands for enhance functionality
        allowedReadDirectories: ['*'],
        allowedWriteDirectories: ['*'],
        enableNetworking: true,
        executionMode: 'unrestricted', // Use unrestricted mode for aglit CLI
        environmentVariables: {
          ...process.env,
          // Add any additional environment variables needed for aglit CLI
          AGLIT_CLI_MODE: 'enhance',
          AGLIT_SESSION_ID: sessionId,
        },
        skipInteractivePty: oneShotMode,
        closeOnCommandComplete: oneShotMode,
      };

      const resolvedAgentId =
        typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : 'enhance-agent';

      // Create terminal session
      const session = await deps.terminalService.getOrCreateSession(
        sessionId,
        options,
        resolvedAgentId
      );

      // Execute the command in the session
      const executionResult = await deps.terminalService.executeCommandInSession(
        session.windowId,
        fullCommand,
        options,
        sessionId
      );

      res.status(201).json({
        success: true,
        sessionId: session.sessionId,
        windowId: session.windowId,
        name: name || 'Terminal Enhancement Session',
        command: fullCommand,
        workingDirectory: session.workingDirectory,
        execution: executionResult,
        stats: deps.terminalService.getSessionStats(session.windowId),
      });
    } catch (error) {
      console.error('Create terminal session error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      res.status(500).json({
        error: 'Failed to create terminal session',
        details: errorMessage,
      });
    }
  };

  // Get terminal session info
  const getSessionHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;

      const session = deps.terminalService.getSession(sessionId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      const stats = deps.terminalService.getSessionStats(sessionId);

      res.json({
        session: {
          sessionId: session.sessionId,
          agentId: session.agentId,
          profileId: session.profileId,
          createdAt: session.createdAt,
          lastActivity: session.lastActivity,
          isActive: session.isActive,
          workingDirectory: session.workingDirectory,
          shell: session.shell,
          executionMode: session.executionMode,
          headless: session.headless,
        },
        stats,
      });
    } catch (error) {
      console.error('Get terminal session error:', error);
      res.status(500).json({ error: 'Failed to get terminal session' });
    }
  };

  // List all terminal sessions
  const listSessionsHandler = async (_req: Request, res: Response) => {
    try {
      const sessions = deps.terminalService.listSessions();

      const sessionList = sessions.map(session => ({
        sessionId: session.sessionId,
        agentId: session.agentId,
        profileId: session.profileId,
        createdAt: session.createdAt,
        lastActivity: session.lastActivity,
        isActive: session.isActive,
        workingDirectory: session.workingDirectory,
        shell: session.shell,
        executionMode: session.executionMode,
        headless: session.headless,
        commandCount: session.commandHistory.length,
      }));

      res.json({ sessions: sessionList });
    } catch (error) {
      console.error('List terminal sessions error:', error);
      res.status(500).json({ error: 'Failed to list terminal sessions' });
    }
  };

  // Execute command in existing session
  const executeCommandHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;
      const { command } = req.body;

      if (!command) {
        return res.status(400).json({ error: 'Command is required' });
      }

      const session = deps.terminalService.getSession(sessionId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      const options: TerminalSecurityOptions = {
        workingDirectory: session.workingDirectory,
        allowedCommands: ['*'],
        enableNetworking: true,
        executionMode: session.executionMode,
        headless: session.headless,
      };

      const executionResult = await deps.terminalService.executeCommandInSession(
        sessionId,
        command,
        options
      );

      res.json({
        success: true,
        sessionId,
        command,
        execution: executionResult,
      });
    } catch (error) {
      console.error('Execute command error:', error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      res.status(500).json({
        error: 'Failed to execute command',
        details: errorMessage,
      });
    }
  };

  // NOTE: Session history endpoint removed - use /terminal/sessions/:windowId/stream with replay instead

  // Close terminal session
  const closeSessionHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;

      const session = deps.terminalService.getSession(sessionId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      await deps.terminalService.closeSession(sessionId);

      res.json({
        success: true,
        message: 'Session closed successfully',
      });
    } catch (error) {
      console.error('Close session error:', error);
      res.status(500).json({ error: 'Failed to close session' });
    }
  };

  // SSE stream for terminal output - single source of truth
  // If PTY is alive: sends backlog + streams live chunks
  // If PTY is dead: sends persisted history as single chunk then closes
  const streamOutputHandler = async (req: Request, res: Response) => {
    const { windowId } = req.params;
    const conversationSessionId =
      typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;
    const remoteReq = req as RemoteAccessRequest;

    if (!windowId) {
      res.status(400).json({ error: 'windowId is required' });
      return;
    }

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
      conversationSessionId,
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
      const rawInput = req.body?.input ?? req.body?.data;
      const input = typeof rawInput === 'string' ? rawInput : null;

      if (!windowId) {
        return res.status(400).json({ error: 'windowId is required' });
      }
      if (input === null) {
        return res.status(400).json({ error: 'input is required' });
      }

      const session = deps.terminalService.getSession(windowId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      const result = await deps.terminalService.sendInput(
        windowId,
        input,
        req.body?.waitForOutput === true,
        typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined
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
      const cols = Number(req.body?.cols);
      const rows = Number(req.body?.rows);

      if (!windowId) {
        return res.status(400).json({ error: 'windowId is required' });
      }
      if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) {
        return res.status(400).json({ error: 'Valid cols and rows are required' });
      }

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

  // Open a visible terminal window for the given session (native terminal or container attach)
  const openWindowHandler = async (req: Request, res: Response) => {
    const { sessionId } = req.params;

    if (!sessionId) {
      return res.status(400).json({
        error: 'session_id_missing',
        message: 'A terminal session id is required.',
      });
    }

    const session = deps.terminalService.getSession(sessionId);
    if (!session) {
      return res.status(404).json({
        error: 'session_not_found',
        message: `Terminal session ${sessionId} was not found.`,
      });
    }

    const { autoRunCommand, displayName } = req.body ?? {};

    try {
      await deps.terminalService.openVisibleTerminal(sessionId, {
        autoRunCommand:
          typeof autoRunCommand === 'string' && autoRunCommand.trim().length > 0
            ? autoRunCommand
            : undefined,
        displayName:
          typeof displayName === 'string' && displayName.trim().length > 0
            ? displayName
            : undefined,
      });

      res.json({
        success: true,
        sessionId,
        windowId: sessionId,
        executionMode: session.executionMode,
      });
    } catch (error) {
      console.error('Open terminal window error:', error);
      res.status(500).json({
        error: 'failed_to_open_terminal_window',
        message: error instanceof Error ? error.message : 'Failed to open terminal window',
      });
    }
  };

  // Register routes
  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: listSessionsHandler,
    },
    {
      path: '/',
      method: 'POST',
      handler: createSessionHandler,
    },
    {
      path: '/:sessionId',
      method: 'GET',
      handler: getSessionHandler,
    },
    {
      path: '/:sessionId/execute',
      method: 'POST',
      handler: executeCommandHandler,
    },
    // NOTE: /:sessionId/history route removed - use /:windowId/stream with replay instead
    {
      path: '/:sessionId',
      method: 'DELETE',
      handler: closeSessionHandler,
    },
    {
      path: '/:sessionId/open-window',
      method: 'POST',
      handler: openWindowHandler,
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
