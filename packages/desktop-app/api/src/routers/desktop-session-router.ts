import { Request, Response } from 'express';
import * as path from 'path';
import * as fs from 'fs';
import { DesktopService } from '../services/core/desktop-automation-service';
import { WindowRecordingService } from '../services/core/window/window-recording-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import {
  listRunningApplications,
  getWindowById,
  getWindowIdentity,
  enumerateWindows,
} from '../services/core/window';

export interface DesktopSessionRouterDependencies {
  desktopService: DesktopService;
  desktopCapturerService?: WindowRecordingService;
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

  // List running applications with their windows (window management service)
  const listRunningAppsHandler = async (_req: Request, res: Response) => {
    try {
      const applications = await listRunningApplications();
      res.json({ applications });
    } catch (error) {
      console.error('List running applications error:', error);
      res.status(500).json({ error: 'Failed to list running applications' });
    }
  };

  // Get windows for a specific application
  const getWindowsHandler = async (req: Request, res: Response) => {
    try {
      const { bundleId } = req.query;
      const filter = typeof bundleId === 'string' ? { bundleId } : {};
      const windows = await enumerateWindows(filter);
      res.json({ windows });
    } catch (error) {
      console.error('Get windows error:', error);
      res.status(500).json({ error: 'Failed to get windows' });
    }
  };

  // Capture a screenshot of a specific window
  const captureWindowHandler = async (req: Request, res: Response) => {
    try {
      const { bundleId, windowId } = req.body;
      const normalizedWindowId =
        typeof windowId === 'string'
          ? windowId.trim()
          : typeof windowId === 'number' && Number.isFinite(windowId)
            ? String(windowId)
            : undefined;

      if (!normalizedWindowId) {
        return res.status(400).json({ error: 'windowId is required' });
      }

      const canonicalBundleId = typeof bundleId === 'string' ? bundleId : undefined;

      const capturerService = deps.desktopCapturerService;
      if (!capturerService) {
        return res.status(501).json({ error: 'Screenshot service not available' });
      }

      // Get window info to verify it exists
      const windowInfo =
        (await getWindowById(normalizedWindowId)) ||
        (canonicalBundleId
          ? await getWindowById(`${canonicalBundleId}:${normalizedWindowId}`)
          : null);
      if (!windowInfo) {
        return res.status(404).json({ error: 'Window not found' });
      }
      const identity = await getWindowIdentity(normalizedWindowId);
      const resolvedAppId = identity?.appId ?? windowInfo.bundleId ?? '';
      const resolvedAppName =
        identity?.appName ?? windowInfo.appName ?? windowInfo.ownerName ?? 'Application';
      const resolvedWindowId = identity?.windowId ?? String(windowInfo.id);
      const resolvedWindowName = identity?.windowName ?? windowInfo.title ?? resolvedAppName;
      const resolvedAppIcon =
        typeof identity?.appIcon === 'string' && identity.appIcon.trim().length > 0
          ? identity.appIcon
          : null;

      // Create a temporary file for the screenshot
      const tmpDir = path.join(process.env.TMPDIR || '/tmp', 'aglit-window-captures');
      if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true });
      }

      const timestamp = Date.now();
      const filename = `window-${normalizedWindowId.replace(/[^a-zA-Z0-9-]/g, '_')}-${timestamp}.png`;
      const outputPath = path.join(tmpDir, filename);

      const resolvedBounds = windowInfo.bounds ?? {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      };
      const bounds = {
        x: resolvedBounds?.x ?? 0,
        y: resolvedBounds?.y ?? 0,
        width: resolvedBounds?.width ?? 0,
        height: resolvedBounds?.height ?? 0,
      };

      // Capture the window screenshot
      await capturerService.captureWindowScreenshot(
        {
          id: String(windowInfo.id),
          numericId: windowInfo.windowNumber,
          bundleId: windowInfo.bundleId,
          appName: windowInfo.ownerName,
          bounds,
        },
        outputPath,
        {
          format: 'png',
          quality: 90,
          allowFocus: false,
        }
      );

      // Read the file and return as base64
      const imageBuffer = await fs.promises.readFile(outputPath);
      const base64 = imageBuffer.toString('base64');

      // Clean up the temp file
      fs.promises.unlink(outputPath).catch(() => {});

      res.json({
        success: true,
        screenshot: {
          data: base64,
          mimeType: 'image/png',
          width: bounds.width,
          height: bounds.height,
          windowTitle: resolvedWindowName,
          windowName: resolvedWindowName,
          appName: resolvedAppName,
          bundleId: resolvedAppId,
          windowId: resolvedWindowId,
          appId: resolvedAppId,
          appIcon: resolvedAppIcon,
        },
      });
    } catch (error) {
      console.error('Capture window error:', error);
      res.status(500).json({ error: 'Failed to capture window screenshot' });
    }
  };

  // Register routes - specific paths MUST come before parameterized routes
  baseRouter.registerRoutes([
    {
      path: '/',
      method: 'GET',
      handler: listSessionsHandler,
    },
    {
      path: '/running-applications',
      method: 'GET',
      handler: listRunningAppsHandler,
    },
    {
      path: '/windows',
      method: 'GET',
      handler: getWindowsHandler,
    },
    {
      path: '/capture-window',
      method: 'POST',
      handler: captureWindowHandler,
    },
    {
      path: '/:sessionId',
      method: 'GET',
      handler: getSessionHandler,
    },
  ]);

  return baseRouter.getRouter();
}
