import { Request, Response } from 'express';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container } from 'tsyringe';
import { DesktopService } from '../services/core/desktop-automation-service';
import { WindowRecordingService } from '../services/core/window/window-recording-service';
import { ChromeExtensionService } from '../services/core/browser/chrome-extension-service';
import {
  enumerateWindows,
  getAppIconBase64,
  getWindowById,
  getWindowIdentity,
  listRunningApplications,
} from '../services/core/window';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';

export interface DesktopSessionRouterDependencies {
  desktopService: DesktopService;
  desktopCapturerService?: WindowRecordingService;
  chromeExtensionService?: ChromeExtensionService;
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

  // List running applications with their windows (via JXA/CGWindowList on macOS)
  const listRunningAppsHandler = async (_req: Request, res: Response) => {
    try {
      const applications = await listRunningApplications();
      res.json({ applications });
    } catch (error) {
      console.error('List running applications error:', error);
      res.status(500).json({ error: 'Failed to list running applications' });
    }
  };

  const listBrowserTabsHandler = async (req: Request, res: Response) => {
    try {
      const rawWindowId = req.query.browserWindowId ?? req.query.windowId;
      const browserWindowId =
        typeof rawWindowId === 'string' && /^\d+$/.test(rawWindowId.trim())
          ? Number(rawWindowId.trim())
          : typeof rawWindowId === 'number' && Number.isFinite(rawWindowId)
            ? Math.trunc(rawWindowId)
            : undefined;
      const chromeExtensionService =
        deps.chromeExtensionService ??
        (() => {
          try {
            return container.resolve(ChromeExtensionService);
          } catch {
            return null;
          }
        })();
      if (!chromeExtensionService) {
        return res.json({ tabs: [], totalTabs: 0, runtime: 'chrome-extension-unavailable' });
      }

      const extensionTabs = await chromeExtensionService.listTabs({ skipAvailabilityCheck: true });
      const tabs = extensionTabs
        .filter(tab => browserWindowId === undefined || tab.windowId === browserWindowId)
        .map(tab => ({
          tabId: tab.id,
          index: tab.index,
          url: typeof tab.url === 'string' ? tab.url : '',
          title:
            typeof tab.title === 'string' && tab.title.trim().length > 0
              ? tab.title.trim()
              : 'Browser Tab',
          isActive: Boolean(tab.active),
          ...(typeof tab.windowId === 'number' ? { windowId: tab.windowId } : {}),
        }));

      res.json({
        tabs,
        totalTabs: tabs.length,
        activeTabIndex: tabs.findIndex(tab => tab.isActive),
        runtime: 'chrome-extension-direct',
      });
    } catch (error) {
      console.error('List browser tabs error:', error);
      res.status(500).json({ error: 'Failed to list browser tabs' });
    }
  };

  // Get windows for a specific application (via JXA/CGWindowList on macOS)
  const getWindowsHandler = async (req: Request, res: Response) => {
    try {
      const { appId } = req.query;
      const filterAppId = typeof appId === 'string' ? appId : undefined;

      const windows = await enumerateWindows(filterAppId ? { appId: filterAppId } : {});
      const appIds = Array.from(
        new Set(windows.map(window => window.appId).filter((id): id is string => Boolean(id)))
      );
      const appIconsEntries = await Promise.all(
        appIds.map(async appId => [appId, await getAppIconBase64(appId).catch(() => null)] as const)
      );
      const appIcons = Object.fromEntries(appIconsEntries);

      const decorated = windows.map(window => ({
        ...window,
        appIcon: window.appId ? (appIcons[window.appId] ?? null) : null,
      }));

      res.json({ windows: decorated, appIcons });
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

      const windowInfo = await getWindowById(normalizedWindowId, { includeOffScreen: true });
      if (!windowInfo) {
        return res.status(404).json({ error: 'Window not found' });
      }

      const identity = await getWindowIdentity(normalizedWindowId, { includeOffScreen: true });
      const resolvedAppId = identity?.appId ?? windowInfo.appId ?? canonicalBundleId ?? '';
      const resolvedAppName =
        identity?.appName ?? windowInfo.appName ?? windowInfo.ownerName ?? 'Application';
      const resolvedWindowId = identity?.windowId ?? String(windowInfo.id);
      const resolvedWindowName = identity?.windowName ?? windowInfo.title ?? resolvedAppName;
      const resolvedAppIcon = identity?.appIcon ?? null;

      // Create a temporary file for the screenshot
      const tmpDir = path.join(os.tmpdir(), 'aglit-window-captures');
      if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true });
      }

      const timestamp = Date.now();
      const filename = `window-${normalizedWindowId.replace(/[^a-zA-Z0-9-]/g, '_')}-${timestamp}.png`;
      const outputPath = path.join(tmpDir, filename);

      const bounds = {
        x: windowInfo.bounds?.x ?? 0,
        y: windowInfo.bounds?.y ?? 0,
        width: windowInfo.bounds?.width ?? 0,
        height: windowInfo.bounds?.height ?? 0,
      };
      const numericId =
        typeof windowInfo.windowNumber === 'number'
          ? windowInfo.windowNumber
          : Number.parseInt(String(windowInfo.id), 10);
      if (!Number.isFinite(numericId)) {
        return res.status(500).json({ error: 'Failed to resolve window identifier' });
      }

      // Capture the window screenshot
      await capturerService.captureWindowScreenshot(
        {
          id: resolvedWindowId,
          numericId,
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
      path: '/browser-tabs',
      method: 'GET',
      handler: listBrowserTabsHandler,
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
