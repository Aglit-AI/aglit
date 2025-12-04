import { Request, Response } from 'express';
import * as path from 'path';
import * as fs from 'fs';
import { DesktopService } from '../services/core/desktop-service';
import { DesktopCapturerService } from '../services/core/desktop-capturer-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { getAppIconBase64 } from '../utils/app-icon-service';

export interface DesktopSessionRouterDependencies {
  desktopService: DesktopService;
  desktopCapturerService?: DesktopCapturerService;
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

  // List running applications with their windows
  // Uses getWindows() which is fast, instead of listRunningApplications() AppleScript which can timeout
  const listRunningAppsHandler = async (_req: Request, res: Response) => {
    try {
      // Get all windows - this is fast and reliable
      const windows = await deps.desktopService.getWindows();

      // Group windows by bundleId to derive running applications
      const appMap = new Map<
        string,
        {
          name: string;
          bundleId: string;
          frontmost: boolean;
          windows: Array<{
            id: number;
            title: string;
            bounds: { x: number; y: number; width: number; height: number };
            isFrontmost: boolean;
          }>;
        }
      >();

      // Filter out system windows and group by bundleId
      const excludedBundleIds = new Set([
        '', // Window Server, etc.
        'com.apple.controlcenter',
        'com.apple.notificationcenterui',
        'com.apple.accessibility.universalAccessAuthWarn',
      ]);

      for (const w of windows) {
        if (!w.bundleId || excludedBundleIds.has(w.bundleId)) continue;
        // Skip windows with very small bounds (likely UI elements)
        if (w.bounds.width < 100 || w.bounds.height < 100) continue;

        const existing = appMap.get(w.bundleId);
        if (existing) {
          existing.windows.push({
            id: w.id,
            title: w.title,
            bounds: w.bounds,
            isFrontmost: w.isFrontmost,
          });
          if (w.isFrontmost) existing.frontmost = true;
        } else {
          appMap.set(w.bundleId, {
            name: w.ownerName || w.bundleId,
            bundleId: w.bundleId,
            frontmost: w.isFrontmost,
            windows: [
              {
                id: w.id,
                title: w.title,
                bounds: w.bounds,
                isFrontmost: w.isFrontmost,
              },
            ],
          });
        }
      }

      // Convert to array and sort (frontmost first, then alphabetically)
      const applications = Array.from(appMap.values()).sort((a, b) => {
        if (a.frontmost !== b.frontmost) return a.frontmost ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      // Fetch icons in parallel (don't block on slow lookups)
      const appsWithIcons = await Promise.all(
        applications.map(async app => {
          const icon = await getAppIconBase64(app.bundleId);
          return { ...app, icon };
        })
      );

      res.json({ applications: appsWithIcons });
    } catch (error) {
      console.error('List running applications error:', error);
      res.status(500).json({ error: 'Failed to list running applications' });
    }
  };

  // Get windows for a specific application
  const getWindowsHandler = async (req: Request, res: Response) => {
    try {
      const { bundleId } = req.query;
      const appIdentifier = typeof bundleId === 'string' ? bundleId : undefined;
      const windows = await deps.desktopService.getWindows(appIdentifier);

      res.json({
        windows: windows.map(w => ({
          id: w.id,
          title: w.title,
          bundleId: w.bundleId,
          ownerName: w.ownerName,
          bounds: w.bounds,
          isFrontmost: w.isFrontmost,
        })),
      });
    } catch (error) {
      console.error('Get windows error:', error);
      res.status(500).json({ error: 'Failed to get windows' });
    }
  };

  // Capture a screenshot of a specific window
  const captureWindowHandler = async (req: Request, res: Response) => {
    try {
      const { bundleId, windowId } = req.body;

      if (!bundleId || typeof bundleId !== 'string') {
        return res.status(400).json({ error: 'bundleId is required' });
      }

      if (windowId === undefined || typeof windowId !== 'number') {
        return res.status(400).json({ error: 'windowId is required and must be a number' });
      }

      const capturerService = deps.desktopCapturerService;
      if (!capturerService) {
        return res.status(501).json({ error: 'Screenshot service not available' });
      }

      // Get window info to verify it exists
      const windowInfo = await deps.desktopService.getWindowById(windowId, bundleId);
      if (!windowInfo) {
        return res.status(404).json({ error: 'Window not found' });
      }

      // Create a temporary file for the screenshot
      const tmpDir = path.join(process.env.TMPDIR || '/tmp', 'aglit-window-captures');
      if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true });
      }

      const timestamp = Date.now();
      const filename = `window-${windowId}-${timestamp}.png`;
      const outputPath = path.join(tmpDir, filename);

      // Capture the window screenshot
      await capturerService.captureWindowScreenshot(
        {
          id: `window:${windowId}`,
          numericId: windowId,
          bundleId,
          appName: windowInfo.ownerName,
          bounds: windowInfo.bounds,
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
          width: windowInfo.bounds.width,
          height: windowInfo.bounds.height,
          windowTitle: windowInfo.title,
          appName: windowInfo.ownerName,
          bundleId,
          windowId,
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
