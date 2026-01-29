import { Request, Response } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DesktopService } from '../services/core/desktop-automation-service';
import { WindowRecordingService } from '../services/core/window/window-recording-service';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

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

  // List running applications with their windows (via Swift ScreenCaptureKit helper)
  const listRunningAppsHandler = async (_req: Request, res: Response) => {
    try {
      const capturerService = deps.desktopCapturerService;
      if (!capturerService) {
        return res.status(501).json({ error: 'Window enumeration service not available' });
      }

      const sckStart = Date.now();
      const sckResult = await capturerService.listWindowsViaScreenCaptureKit({
        includeOffScreen: false,
      });
      console.log(
        `⏱️ [ListRunningApps] SCK listWindows took ${Date.now() - sckStart}ms, found ${sckResult?.windows?.length ?? 0} windows`
      );

      if (!sckResult) {
        return res.status(503).json({ error: 'Failed to enumerate windows' });
      }

      // Group windows by appBundleId to create application list
      const appMap = new Map<
        string,
        {
          name: string;
          appId: string;
          frontmost: boolean;
          icon?: string | null;
          windows: Array<{
            id: string;
            title: string;
            bounds?: { x: number; y: number; width: number; height: number };
            isFrontmost: boolean;
            windowNumber?: number;
          }>;
        }
      >();

      for (const w of sckResult.windows) {
        const bundleId = w.appBundleId ?? '';
        if (!bundleId) continue; // Skip windows without bundle ID

        let app = appMap.get(bundleId);
        if (!app) {
          app = {
            name: w.appName ?? '',
            appId: bundleId,
            frontmost: false,
            icon: sckResult.appIcons?.[bundleId] ?? null,
            windows: [],
          };
          appMap.set(bundleId, app);
        }

        app.windows.push({
          id: String(w.windowNumber),
          title: w.title ?? '',
          bounds: w.bounds ?? undefined,
          isFrontmost: false,
          windowNumber: w.windowNumber,
        });
      }

      const applications = Array.from(appMap.values());
      res.json({ applications });
    } catch (error) {
      console.error('List running applications error:', error);
      res.status(500).json({ error: 'Failed to list running applications' });
    }
  };

  // Get windows for a specific application (via Swift ScreenCaptureKit helper)
  const getWindowsHandler = async (req: Request, res: Response) => {
    try {
      const { appId } = req.query;
      const filterAppId = typeof appId === 'string' ? appId : undefined;

      const capturerService = deps.desktopCapturerService;
      if (!capturerService) {
        return res.status(501).json({ error: 'Window enumeration service not available' });
      }

      const sckStart = Date.now();
      const sckResult = await capturerService.listWindowsViaScreenCaptureKit({
        includeOffScreen: false,
      });
      console.log(
        `⏱️ [GetWindows] SCK listWindows took ${Date.now() - sckStart}ms, found ${sckResult?.windows?.length ?? 0} windows`
      );

      if (!sckResult) {
        return res.status(503).json({ error: 'Failed to enumerate windows' });
      }

      // Convert SCK window info to EnumeratedWindow format and filter by appId if provided
      const windows = sckResult.windows
        .filter(w => !filterAppId || w.appBundleId === filterAppId)
        .map(w => ({
          id: String(w.windowNumber),
          windowNumber: w.windowNumber,
          title: w.title ?? '',
          appName: w.appName ?? '',
          appId: w.appBundleId ?? '',
          ownerName: w.appName ?? '',
          isOnScreen: w.isOnScreen,
          bounds: w.bounds ?? undefined,
          appIcon: w.appBundleId ? (sckResult.appIcons?.[w.appBundleId] ?? null) : null,
        }));

      res.json({ windows, appIcons: sckResult.appIcons ?? {} });
    } catch (error) {
      console.error('Get windows error:', error);
      res.status(500).json({ error: 'Failed to get windows' });
    }
  };

  // Capture a screenshot of a specific window (via Swift ScreenCaptureKit helper)
  const captureWindowHandler = async (req: Request, res: Response) => {
    try {
      const { appId, windowId } = req.body;
      const normalizedWindowId =
        typeof windowId === 'string'
          ? windowId.trim()
          : typeof windowId === 'number' && Number.isFinite(windowId)
            ? String(windowId)
            : undefined;

      if (!normalizedWindowId) {
        return res.status(400).json({ error: 'windowId is required' });
      }

      const canonicalBundleId = typeof appId === 'string' ? appId : undefined;

      const capturerService = deps.desktopCapturerService;
      if (!capturerService) {
        return res.status(501).json({ error: 'Screenshot service not available' });
      }

      // Use Swift ScreenCaptureKit helper for window lookup
      const numericWindowId = parseInt(normalizedWindowId, 10);
      const sckStart = Date.now();
      const sckResult = await capturerService.listWindowsViaScreenCaptureKit({
        includeOffScreen: true,
      });
      console.log(
        `⏱️ [CaptureWindow] SCK listWindows took ${Date.now() - sckStart}ms, found ${sckResult?.windows?.length ?? 0} windows`
      );

      if (!sckResult) {
        return res.status(503).json({ error: 'Failed to enumerate windows' });
      }

      const sckWindow = sckResult.windows.find(
        w =>
          w.windowNumber === numericWindowId ||
          (canonicalBundleId &&
            w.appBundleId === canonicalBundleId &&
            w.windowNumber === numericWindowId)
      );

      if (!sckWindow) {
        return res.status(404).json({ error: 'Window not found' });
      }

      const resolvedAppId = sckWindow.appBundleId ?? '';
      const resolvedAppName = sckWindow.appName ?? 'Application';
      const resolvedWindowId = String(sckWindow.windowNumber);
      const resolvedWindowName = sckWindow.title ?? resolvedAppName;
      const resolvedAppIcon = resolvedAppId ? (sckResult.appIcons?.[resolvedAppId] ?? null) : null;

      // Create a temporary file for the screenshot
      const tmpDir = path.join(os.tmpdir(), 'aglit-window-captures');
      if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true });
      }

      const timestamp = Date.now();
      const filename = `window-${normalizedWindowId.replace(/[^a-zA-Z0-9-]/g, '_')}-${timestamp}.png`;
      const outputPath = path.join(tmpDir, filename);

      const bounds = {
        x: sckWindow.bounds?.x ?? 0,
        y: sckWindow.bounds?.y ?? 0,
        width: sckWindow.bounds?.width ?? 0,
        height: sckWindow.bounds?.height ?? 0,
      };

      // Capture the window screenshot
      await capturerService.captureWindowScreenshot(
        {
          id: resolvedWindowId,
          numericId: sckWindow.windowNumber,
          appId: resolvedAppId,
          appName: resolvedAppName,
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
          appId: resolvedAppId,
          windowId: resolvedWindowId,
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
