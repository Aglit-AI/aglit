/**
 * electron-bridge-server.ts
 *
 * HTTP bridge server for Electron-only APIs.
 * This runs inside the Electron main process and exposes native features
 * that the standalone API server can call via HTTP.
 *
 * Every route except /bridge/health requires the local app credential in
 * x-aglit-bridge-token, and the server answers only loopback hosts.
 *
 * Endpoints:
 * - POST /bridge/notification - Show native notification
 * - POST /bridge/dialog - Show native dialog
 * - POST /bridge/focus - Focus the app window
 * - POST /bridge/open-chat - Open a chat session in the running app window
 * - GET /bridge/windows - List active Electron windows for debugging/automation
 * - POST /bridge/touch-id - Request Touch ID authentication
 * - GET /bridge/app-info - Get app version, paths, etc.
 * - POST /bridge/updater/check - Check for updates
 * - POST /bridge/updater/download - Download update
 * - POST /bridge/updater/install - Install update
 */

import express, { type Express, type Request, type Response } from 'express';
import http from 'http';
import { timingSafeEqual } from 'crypto';
import { app, BrowserWindow, Notification, dialog, shell, systemPreferences } from 'electron';
import {
  parsePersistentPublisherOrchestrationRequest,
  type PersistentPublisherOrchestrationRequest,
} from '../api/src/services/remote/persistent-publisher-orchestrator';
import { getLocalRequestRefusal, logLocalRequestRefusal } from '../api/src/middleware/local-api-guard';

// Links the app may hand to the operating system.
const EXTERNAL_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

// Use 49121 to avoid conflict with Remote Access Server (49118), Remote Chat Server (49119),
// and Remote Webhook Server (49120).
const DEFAULT_BRIDGE_PORT = 49121;

export interface ElectronBridgeOptions {
  port?: number;
  host?: string;
  mainWindow?: BrowserWindow | null;
  autoUpdaterService?: any; // AutoUpdaterService instance
  openChatSession?: (args: {
    sessionId: string;
    employeeId?: string;
    mode?: 'text' | 'voice';
    skipIntroPhrase?: boolean;
    hideLiveStreams?: boolean;
    focus?: boolean;
  }) => Promise<void>;
  orchestratePersistentPublisher?: (
    request: PersistentPublisherOrchestrationRequest
  ) => Promise<void>;
  getLocalBridgeToken?: () => string | null;
}

export interface ElectronBridgeServer {
  app: Express;
  httpServer: http.Server;
  port: number;
  close: () => Promise<void>;
  setMainWindow: (window: BrowserWindow | null) => void;
  setAutoUpdaterService: (service: any) => void;
}

/**
 * Create and start the Electron bridge server.
 */
export async function startElectronBridgeServer(
  options: ElectronBridgeOptions = {}
): Promise<ElectronBridgeServer> {
  const {
    port = Number.parseInt(process.env.ELECTRON_BRIDGE_PORT || `${DEFAULT_BRIDGE_PORT}`, 10),
    host = '127.0.0.1',
  } = options;

  let mainWindow = options.mainWindow || null;
  let autoUpdaterService = options.autoUpdaterService || null;
  const openChatSession = options.openChatSession;
  const orchestratePersistentPublisher = options.orchestratePersistentPublisher;
  const executeJsBridgeEnabled =
    !app.isPackaged || (process.env.AGLIT_ENABLE_EXECUTE_JS_BRIDGE || '').trim() === '1';

  const bridgeApp = express();
  const hasValidLocalBridgeToken = (req: Request): boolean => {
    const expected = options.getLocalBridgeToken?.()?.trim() || '';
    const received = String(req.headers['x-aglit-bridge-token'] || '').trim();
    if (!expected || !received) return false;
    const expectedBuffer = Buffer.from(expected);
    const receivedBuffer = Buffer.from(received);
    return (
      expectedBuffer.length === receivedBuffer.length &&
      timingSafeEqual(expectedBuffer, receivedBuffer)
    );
  };

  bridgeApp.use((req: Request, res: Response, next) => {
    // Only local processes call this server, so a request from any web page is refused.
    const refusal = getLocalRequestRefusal(req, req.path) ?? (req.headers.origin ? 'foreign_origin' : null);
    if (refusal) {
      logLocalRequestRefusal('bridge', req, req.path, refusal);
      res.status(403).json({ success: false, error: refusal });
      return;
    }
    const isHealth = ['GET', 'HEAD'].includes(req.method) && req.path === '/bridge/health';
    if (!isHealth && !hasValidLocalBridgeToken(req)) {
      logLocalRequestRefusal('bridge', req, req.path, 'credential_required');
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    next();
  });
  bridgeApp.use(express.json());

  // Health check
  bridgeApp.get('/bridge/health', (req: Request, res: Response) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      electron: {
        version: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
      },
    });
  });

  bridgeApp.post(
    '/bridge/persistent-publisher/orchestrate',
    async (req: Request, res: Response) => {
      if (!orchestratePersistentPublisher) {
        res.status(503).json({ success: false, error: 'Publisher lifecycle unavailable' });
        return;
      }
      const request = parsePersistentPublisherOrchestrationRequest(req.body);
      if (!request) {
        res.status(400).json({ success: false, error: 'Invalid publisher request' });
        return;
      }
      try {
        await orchestratePersistentPublisher(request);
        res.json({ success: true });
      } catch (error) {
        res.status(503).json({
          success: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  );

  // App info endpoint
  bridgeApp.get('/bridge/app-info', (req: Request, res: Response) => {
    try {
      res.json({
        success: true,
        appVersion: app.getVersion(),
        appName: app.getName(),
        appPath: app.getAppPath(),
        userDataPath: app.getPath('userData'),
        logsPath: app.getPath('logs'),
        isPackaged: app.isPackaged,
        platform: process.platform,
        arch: process.arch,
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  bridgeApp.get('/bridge/windows', (_req: Request, res: Response) => {
    try {
      const windows = BrowserWindow.getAllWindows()
        .filter(win => !win.isDestroyed())
        .map(win => ({
          id: win.id,
          title: win.getTitle(),
          url: win.webContents.getURL(),
          visible: win.isVisible(),
          focused: win.isFocused(),
          bounds: win.getBounds(),
        }));

      res.json({
        success: true,
        windows,
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Show notification
  bridgeApp.post('/bridge/notification', (req: Request, res: Response) => {
    try {
      const { title, body, silent = false } = req.body;

      if (!Notification.isSupported()) {
        return res.status(400).json({
          success: false,
          error: 'Notifications not supported on this platform',
        });
      }

      const notification = new Notification({
        title: title || 'Aglit AI',
        body: body || '',
        silent,
      });

      notification.show();

      notification.on('click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
        }
      });

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Show dialog
  bridgeApp.post('/bridge/dialog', async (req: Request, res: Response) => {
    try {
      const { type, options } = req.body;

      let result: any;

      switch (type) {
        case 'message':
          result = mainWindow
            ? await dialog.showMessageBox(mainWindow, options)
            : await dialog.showMessageBox(options);
          break;
        case 'open':
          result = mainWindow
            ? await dialog.showOpenDialog(mainWindow, options)
            : await dialog.showOpenDialog(options);
          break;
        case 'save':
          result = mainWindow
            ? await dialog.showSaveDialog(mainWindow, options)
            : await dialog.showSaveDialog(options);
          break;
        case 'error':
          dialog.showErrorBox(options.title || 'Error', options.content || '');
          result = { success: true };
          break;
        default:
          return res.status(400).json({
            success: false,
            error: `Unknown dialog type: ${type}`,
          });
      }

      res.json({ success: true, result });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Focus app window
  bridgeApp.post('/bridge/focus', (req: Request, res: Response) => {
    try {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        mainWindow.show();
      } else {
        // Try to focus any window
        const windows = BrowserWindow.getAllWindows();
        if (windows.length > 0) {
          windows[0].focus();
        }
      }

      // Also bring app to front on macOS
      if (process.platform === 'darwin') {
        app.focus({ steal: true });
      }

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Open a chat session in the running app window without re-launching a second app process.
  bridgeApp.post('/bridge/open-chat', async (req: Request, res: Response) => {
    const normalizeBoolean = (value: unknown): boolean => {
      if (typeof value === 'boolean') {
        return value;
      }
      const normalized = String(value ?? '')
        .trim()
        .toLowerCase();
      return normalized === '1' || normalized === 'true' || normalized === 'yes';
    };

    try {
      const sessionId = String(req.body?.sessionId ?? '').trim();
      if (!sessionId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId is required',
        });
      }

      const employeeId = String(req.body?.employeeId ?? '').trim();
      const mode =
        String(req.body?.mode ?? '')
          .trim()
          .toLowerCase() === 'text'
          ? 'text'
          : 'voice';
      const skipIntroPhrase = normalizeBoolean(req.body?.skipIntroPhrase);
      const hideLiveStreams = normalizeBoolean(req.body?.hideLiveStreams);
      const shouldFocus = req.body?.focus === undefined ? true : normalizeBoolean(req.body?.focus);

      if (openChatSession) {
        await openChatSession({
          sessionId,
          employeeId: employeeId || undefined,
          mode,
          skipIntroPhrase,
          hideLiveStreams,
          focus: shouldFocus,
        });
        return res.json({ success: true });
      }

      if (!shouldFocus) {
        return res.json({ success: true });
      }

      const targetWindow =
        mainWindow && !mainWindow.isDestroyed()
          ? mainWindow
          : BrowserWindow.getAllWindows().find(win => !win.isDestroyed()) || null;
      if (!targetWindow) {
        return res.status(503).json({
          success: false,
          error: 'No app window available',
        });
      }

      if (shouldFocus) {
        if (targetWindow.isMinimized()) {
          targetWindow.restore();
        }
        targetWindow.show();
        targetWindow.focus();
      }

      targetWindow.webContents.send('deep-link-open-chat', {
        sessionId,
        employeeId: employeeId || '',
        mode,
        skipIntroPhrase,
        hideLiveStreams,
        focus: shouldFocus,
      });

      return res.json({ success: true });
    } catch (error: any) {
      return res.status(500).json({
        success: false,
        error: error?.message || String(error),
      });
    }
  });

  // Touch ID authentication
  bridgeApp.post('/bridge/touch-id', async (req: Request, res: Response) => {
    try {
      const { reason } = req.body;

      if (process.platform !== 'darwin') {
        return res.status(400).json({
          success: false,
          error: 'Touch ID is only available on macOS',
        });
      }

      const canPrompt = systemPreferences.canPromptTouchID();
      if (!canPrompt) {
        return res.status(400).json({
          success: false,
          error: 'Touch ID not available or not configured',
        });
      }

      await systemPreferences.promptTouchID(reason || 'authenticate');
      res.json({ success: true });
    } catch (error: any) {
      res.status(401).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Open external URL
  bridgeApp.post('/bridge/open-external', async (req: Request, res: Response) => {
    try {
      let target: URL | null = null;
      try { target = new URL(String(req.body?.url ?? '')); } catch { /* Refused below. */ }
      if (!target || !EXTERNAL_URL_PROTOCOLS.has(target.protocol)) {
        logLocalRequestRefusal('bridge', req, req.path, 'unsupported_url_protocol');
        res.status(400).json({ success: false, error: 'Only http, https and mailto links can be opened' });
        return;
      }
      await shell.openExternal(target.href);
      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Auto-updater endpoints
  bridgeApp.get('/bridge/updater/status', (req: Request, res: Response) => {
    try {
      if (!autoUpdaterService) {
        return res.status(503).json({
          success: false,
          error: 'Auto-updater not available',
        });
      }

      const typedUpdater = autoUpdaterService as {
        getUpdateStatus?: () => unknown;
        getStatus?: () => unknown;
      };
      res.json({
        success: true,
        status: typedUpdater.getUpdateStatus?.() ?? typedUpdater.getStatus?.() ?? 'unknown',
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  bridgeApp.post('/bridge/updater/check', async (req: Request, res: Response) => {
    try {
      if (!autoUpdaterService) {
        return res.status(503).json({
          success: false,
          error: 'Auto-updater not available',
        });
      }

      const result = await autoUpdaterService.checkForUpdates();
      res.json({ success: true, result });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  bridgeApp.post('/bridge/updater/download', async (req: Request, res: Response) => {
    try {
      if (!autoUpdaterService) {
        return res.status(503).json({
          success: false,
          error: 'Auto-updater not available',
        });
      }

      const result = await autoUpdaterService.downloadUpdate();
      res.json({ success: true, result });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  bridgeApp.post('/bridge/updater/install', async (req: Request, res: Response) => {
    try {
      if (!autoUpdaterService) {
        return res.status(503).json({
          success: false,
          error: 'Auto-updater not available',
        });
      }

      const started = Boolean(autoUpdaterService.installUpdate?.());
      if (!started) {
        return res.status(409).json({
          success: false,
          error: 'No downloaded update is ready to install',
        });
      }

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Execute JavaScript in renderer
  // Optional: target a concrete windowId; otherwise use the main window.
  bridgeApp.post('/bridge/execute-js', async (req: Request, res: Response) => {
    if (!executeJsBridgeEnabled) {
      return res.status(403).json({
        success: false,
        error: 'execute-js bridge is disabled in packaged builds',
      });
    }

    try {
      const { code, timeout = 30000, targetWindow: targetWindowType = 'main', windowId } = req.body;

      if (!code || typeof code !== 'string') {
        return res.status(400).json({
          success: false,
          error: 'code parameter is required and must be a string',
        });
      }

      // Find the appropriate window based on targetWindow parameter
      const windows = BrowserWindow.getAllWindows().filter(
        win => !win.isDestroyed() && !win.webContents.getURL().includes('devtools')
      );

      let targetWindow: BrowserWindow | null = null;

      const normalizedWindowId =
        typeof windowId === 'number' && Number.isFinite(windowId) ? windowId : null;

      if (normalizedWindowId !== null) {
        targetWindow = windows.find(win => win.id === normalizedWindowId) || null;
      } else {
        // Default: target the main window.
        // First check if mainWindow reference is valid
        if (mainWindow && !mainWindow.isDestroyed()) {
          targetWindow = mainWindow;
        } else {
          // Use the remaining product window.
          targetWindow =
            windows[0] ||
            null;
        }
      }

      if (!targetWindow) {
        return res.status(503).json({
          success: false,
          error: 'No main window available',
        });
      }

      const webContents = targetWindow.webContents;
      if (!webContents || webContents.isDestroyed()) {
        return res.status(503).json({
          success: false,
          error: 'WebContents not available',
        });
      }

      // Wrap the code to capture both result and errors
      const wrappedCode = `
        (async () => {
          try {
            const __result__ = await (async () => { ${code} })();
            return { success: true, result: __result__ };
          } catch (e) {
            return { success: false, error: e.message, stack: e.stack };
          }
        })()
      `;

      // Execute with timeout
      const timeoutMs = Math.min(Math.max(Number(timeout) || 30000, 1000), 60000);
      const resultPromise = webContents.executeJavaScript(wrappedCode, true);
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Execution timed out after ${timeoutMs}ms`)), timeoutMs)
      );

      const result = (await Promise.race([resultPromise, timeoutPromise])) as {
        success: boolean;
        result?: unknown;
        error?: string;
        stack?: string;
      };

      if (!result.success) {
        return res.status(500).json({
          success: false,
          error: result.error,
          stack: result.stack,
        });
      }

      // Serialize the result safely
      let serializedResult: unknown;
      try {
        serializedResult = JSON.parse(JSON.stringify(result.result));
      } catch {
        serializedResult = String(result.result);
      }

      res.json({
        success: true,
        result: serializedResult,
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  });

  // Quit app
  bridgeApp.post('/bridge/quit', (req: Request, res: Response) => {
    res.json({ success: true });
    setTimeout(() => {
      app.quit();
    }, 100);
  });

  // Create HTTP server
  const httpServer = http.createServer(bridgeApp);

  // Start listening
  await new Promise<void>((resolve, reject) => {
    httpServer.listen(port, host, () => {
      console.log(`[Electron Bridge] Running on http://${host}:${port}`);
      resolve();
    });
    httpServer.on('error', reject);
  });

  const close = async () => {
    console.log('[Electron Bridge] Shutting down...');
    await new Promise<void>(resolve => {
      httpServer.close(() => resolve());
    });
  };

  return {
    app: bridgeApp,
    httpServer,
    port,
    close,
    setMainWindow: (window: BrowserWindow | null) => {
      mainWindow = window;
    },
    setAutoUpdaterService: (service: any) => {
      autoUpdaterService = service;
    },
  };
}

export default startElectronBridgeServer;
