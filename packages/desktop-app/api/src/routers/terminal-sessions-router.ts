import { Request, Response } from 'express';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { TerminalService, TerminalSecurityOptions } from '../services/core/terminal/terminal-automation-service';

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
      const { name, command, args, cwd, oneShot } = req.body;

      if (!command) {
        return res.status(400).json({ error: 'Command is required' });
      }

      console.log(`🚀 [TerminalSessionsRouter] Creating terminal session: ${name || 'Unnamed'}`);
      console.log(`📝 [TerminalSessionsRouter] Command: ${command}`);
      console.log(`📁 [TerminalSessionsRouter] Working directory: ${cwd || process.cwd()}`);
      console.log(`🎯 [TerminalSessionsRouter] One-shot mode: ${oneShot ? 'enabled' : 'disabled'}`);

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
        workingDirectory: cwd || process.cwd(),
        allowedCommands: ['*'], // Allow all commands for enhance functionality
        allowedReadDirectories: cwd ? [cwd] : [process.cwd()],
        allowedWriteDirectories: cwd ? [cwd] : [process.cwd()],
        enableNetworking: true,
        executionMode: 'unrestricted', // Use unrestricted mode for aglit CLI
        environmentVariables: {
          ...process.env,
          // Add any additional environment variables needed for aglit CLI
          AGLIT_CLI_MODE: 'enhance',
          AGLIT_SESSION_ID: sessionId,
        },
      };

      // Create terminal session
      const session = await deps.terminalService.getOrCreateSession(
        sessionId,
        options,
        'enhance-agent'
      );

      // Execute the command in the session
      const executionResult = await deps.terminalService.executeCommandInSession(
        sessionId,
        fullCommand,
        options
      );

      res.status(201).json({
        success: true,
        sessionId: session.sessionId,
        name: name || 'Terminal Enhancement Session',
        command: fullCommand,
        workingDirectory: session.workingDirectory,
        execution: executionResult,
        stats: deps.terminalService.getSessionStats(sessionId),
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

  // Get session history
  const getSessionHistoryHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;

      const session = deps.terminalService.getSession(sessionId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      const history = deps.terminalService.getSessionHistory(sessionId);

      res.json({
        sessionId,
        history,
        count: history.length,
      });
    } catch (error) {
      console.error('Get session history error:', error);
      res.status(500).json({ error: 'Failed to get session history' });
    }
  };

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
    const { terminalId } = req.params;
    const conversationSessionId =
      typeof req.query.sessionId === 'string' ? req.query.sessionId : undefined;

    if (!terminalId) {
      res.status(400).json({ error: 'terminalId is required' });
      return;
    }

    // Check if this is a live session
    const session = deps.terminalService.getSession(terminalId);
    const isLive = session?.isActive === true;

    // Set up SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    // Send initial status
    res.write(
      `data: ${JSON.stringify({
        type: 'status',
        status: isLive ? 'live' : 'replay',
        terminalId,
      })}\n\n`
    );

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
      terminalId,
      conversationSessionId,
      payload => {
        if (closed || res.writableEnded) {
          cleanup();
          return;
        }

        try {
          res.write(
            `data: ${JSON.stringify({
              type: 'output',
              content: payload.chunk,
              sequence: payload.sequence,
            })}\n\n`
          );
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
          res.write(
            `data: ${JSON.stringify({
              type: 'ended',
              reason: 'session_inactive',
            })}\n\n`
          );
          res.end();
          cleanup();
        }
      }, 500);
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
        terminalId: sessionId,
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
    {
      path: '/:sessionId/history',
      method: 'GET',
      handler: getSessionHistoryHandler,
    },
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
      path: '/:terminalId/stream',
      method: 'GET',
      handler: streamOutputHandler,
    },
  ]);

  return baseRouter.getRouter();
}
