import { Request, Response } from 'express';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { TerminalService, TerminalSecurityOptions } from '../services/core/terminal-service';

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
        headless: false, // Open visible terminal for user interaction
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
  const listSessionsHandler = async (req: Request, res: Response) => {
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

  // Open a visible terminal window for an existing session
  const openWindowHandler = async (req: Request, res: Response) => {
    const { sessionId } = req.params;

    try {
      const session = deps.terminalService.getSession(sessionId);
      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      if (session.executionMode === 'container') {
        const containerSession = session.containerSession;
        if (!containerSession) {
          return res.status(400).json({ error: 'Terminal container session not available' });
        }

        const backend = await deps.terminalService
          .getContainerManager()
          .getBackend(containerSession.runtime);
        await backend.openTerminalWindow(
          containerSession,
          session.agentId || 'Terminal Session',
          sessionId,
          {
            allowedCommands: session.allowedCommands,
          }
        );
      } else {
        await deps.terminalService.openVisibleTerminal(session.workingDirectory, sessionId);
        session.headless = false;
      }

      return res.json({
        success: true,
        sessionId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to open terminal window';
      console.error('Open terminal window error:', error);
      return res.status(500).json({ error: message });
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
  ]);

  return baseRouter.getRouter();
}
