import { Request, Response } from 'express';
import { DesktopService } from '../services/tool/first-party-providers/desktop/desktop-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface DesktopSessionRouterDependencies {
  desktopService: DesktopService;
}

export function createDesktopSessionRouter(
  deps: DesktopSessionRouterDependencies,
  config?: BaseRouterConfig
) {
  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'desktop-sessions',
  });

  // List all desktop sessions, optionally filtered by agentId
  const listSessionsHandler = async (req: Request, res: Response) => {
    try {
      const { agentId } = req.query;

      let sessions;
      if (agentId && typeof agentId === 'string') {
        sessions = deps.desktopService.getAgentSessions(agentId);
      } else {
        sessions = deps.desktopService.getAllSessions();
      }

      res.json({ sessions });
    } catch (error) {
      console.error('List desktop sessions error:', error);
      res.status(500).json({ error: 'Failed to list desktop sessions' });
    }
  };

  // Get a specific desktop session
  const getSessionHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;
      const { agentId } = req.query;

      if (!agentId || typeof agentId !== 'string') {
        return res.status(400).json({ error: 'agentId query parameter is required' });
      }

      const session = deps.desktopService.getSession(sessionId, agentId);

      if (!session) {
        return res.status(404).json({ error: 'Session not found' });
      }

      res.json({ session });
    } catch (error) {
      console.error('Get desktop session error:', error);
      res.status(500).json({ error: 'Failed to get desktop session' });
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
      path: '/:sessionId',
      method: 'GET',
      handler: getSessionHandler,
    },
  ]);

  return baseRouter.getRouter();
}
