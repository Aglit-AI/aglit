import { BrowserWindow, ipcMain, screen, app, shell } from 'electron';
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { container } from 'tsyringe';
import type { DesktopService } from '../api/src/services/core/desktop-automation-service';

type ProactiveLearningFrameSummary = {
  id: string;
  timestamp: number;
  action: string;
  jsonPath: string;
};

type ProactiveLearningFramePayload = {
  id: string;
  timestamp: number;
  action: string;
  payload: unknown;
  recordedAt: string;
};

const DEFAULT_LIMIT = 200;
let proactiveLearningWindow: BrowserWindow | null = null;
let handlersRegistered = false;
let allowClose = false;
const GLOBAL_WINDOW_KEY = '__proactiveLearningWindow__';

export function setupProactiveLearningHandlers(): void {
  if (handlersRegistered) return;
  handlersRegistered = true;

  app.on('before-quit', () => {
    allowClose = true;
    if (proactiveLearningWindow && !proactiveLearningWindow.isDestroyed()) {
      proactiveLearningWindow.close();
    }
  });

  ipcMain.handle('proactive-learning:open', () => {
    openProactiveLearningWindow();
    return { success: true };
  });

  ipcMain.handle('proactive-learning:close', () => {
    closeProactiveLearningWindow();
    return { success: true };
  });

  ipcMain.handle('proactive-learning:get-state', () => {
    return { open: proactiveLearningWindow !== null && !proactiveLearningWindow.isDestroyed() };
  });

  ipcMain.handle(
    'proactive-learning:list-frames',
    (_event, args?: { limit?: number; offset?: number; tail?: boolean }) => {
      const limit = typeof args?.limit === 'number' ? args.limit : DEFAULT_LIMIT;
      const offset = typeof args?.offset === 'number' ? args.offset : 0;
      const tail = args?.tail === true;
      return listProactiveFrames(limit, offset, tail);
    }
  );

  ipcMain.handle(
    'proactive-learning:record-frame',
    (_event, args?: { action?: string; timestamp?: number; payload?: unknown }) => {
      const action = typeof args?.action === 'string' ? args.action.trim() : '';
      if (!action) {
        return { success: false, error: 'action required' };
      }
      const timestamp = typeof args?.timestamp === 'number' ? args.timestamp : Date.now();
      return recordProactiveFrame({ action, timestamp, payload: args?.payload });
    }
  );

  ipcMain.handle('proactive-learning:open-json', async (_event, args?: { jsonPath?: string }) => {
    if (!args?.jsonPath) {
      return { success: false, error: 'jsonPath required' };
    }
    const jsonPath = expandHomeDir(args.jsonPath);
    try {
      await new Promise<void>((resolve, reject) => {
        execFile('open', ['-a', 'TextEdit', jsonPath], error => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
    } catch {
      const result = await shell.openPath(jsonPath);
      if (result) {
        return { success: false, error: result };
      }
    }
    return { success: true };
  });

  ipcMain.handle('proactive-learning:get-frame', (_event, args?: { jsonPath?: string }) => {
    if (!args?.jsonPath) {
      return { success: false, error: 'jsonPath required' };
    }
    const jsonPath = expandHomeDir(args.jsonPath);
    if (!fs.existsSync(jsonPath)) {
      return { success: false, error: 'Frame not found' };
    }
    try {
      const raw = fs.readFileSync(jsonPath, 'utf8');
      const payload = JSON.parse(raw);
      return { success: true, data: payload };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to read frame',
      };
    }
  });

  ipcMain.handle('proactive-learning:get-frontmost-window', async () => {
    try {
      if (!container.isRegistered('DesktopService')) {
        return { success: false, error: 'DesktopService not available' };
      }
      const desktopService = container.resolve<DesktopService>('DesktopService');
      const frontmost = await desktopService.getFrontmostWindow();
      if (!frontmost?.appId || frontmost.id === undefined) {
        return { success: false, error: 'No frontmost window detected' };
      }
      return {
        success: true,
        data: {
          appId: frontmost.appId,
          windowId: String(frontmost.id),
          ownerName: frontmost.ownerName ?? undefined,
          title: frontmost.title ?? undefined,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Failed to fetch frontmost window',
      };
    }
  });

  ipcMain.handle('proactive-learning:get-history', () => {
    return getProactiveHistory();
  });
}

export function openProactiveLearningWindow(): void {
  const existing = getExistingProactiveWindow();
  if (existing) {
    proactiveLearningWindow = existing;
    existing.show();
    existing.focus();
    return;
  }

  const preloadPath = path.join(__dirname, 'preload.js');
  const disableBackgroundThrottling =
    (process.env.AGLIT_DISABLE_BACKGROUND_THROTTLING || '').trim() === '1';
  const { height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
  const windowWidth = 380;
  const windowHeight = Math.max(260, Math.round(screenHeight / 2.6));
  proactiveLearningWindow = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    frame: false,
    backgroundColor: '#0f172a',
    title: 'Proactive Learning',
    resizable: false,
    minimizable: true,
    maximizable: false,
    closable: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: !disableBackgroundThrottling,
    },
  });

  // Use path-based detection to match main.ts behavior
  const execPath = process.execPath || process.argv[0] || '';
  const isDev = (() => {
    if (process.env.NODE_ENV === 'production') return false;
    if (process.env.NODE_ENV === 'development') return true;
    // If running from a bundled .app, it's production
    if (execPath.includes('.app/Contents/MacOS/')) return false;
    // If running from dist-electron or node_modules/.bin, it's likely development
    if (execPath.includes('dist-electron') || execPath.includes('node_modules/.bin/electron'))
      return true;
    return true;
  })();

  if (isDev) {
    const devURL =
      process.env.VITE_DEV_SERVER_URL ||
      `http://localhost:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`;
    void proactiveLearningWindow.loadURL(`${devURL}/proactive-learning.html`);
  } else {
    // In production, load from Express server (same as main window)
    const serverPort = parseInt(process.env.SERVER_PORT || '49117');
    void proactiveLearningWindow.loadURL(`http://localhost:${serverPort}/proactive-learning.html`);
  }

  proactiveLearningWindow.on('close', event => {
    if (!allowClose) {
      event.preventDefault();
      return;
    }
  });

  proactiveLearningWindow.on('closed', () => {
    proactiveLearningWindow = null;
    const globalAny = global as typeof globalThis & Record<string, BrowserWindow | undefined>;
    globalAny[GLOBAL_WINDOW_KEY] = undefined;
  });

  const globalAny = global as typeof globalThis & Record<string, BrowserWindow | undefined>;
  globalAny[GLOBAL_WINDOW_KEY] = proactiveLearningWindow;
}

function closeProactiveLearningWindow(): void {
  const existing = getExistingProactiveWindow();
  if (existing && !existing.isDestroyed()) {
    allowClose = true;
    existing.close();
    allowClose = false;
  }
}

function getExistingProactiveWindow(): BrowserWindow | null {
  const globalAny = global as typeof globalThis & Record<string, BrowserWindow | undefined>;
  const cached = globalAny[GLOBAL_WINDOW_KEY];
  if (cached && !cached.isDestroyed()) {
    return cached;
  }
  const windows = BrowserWindow.getAllWindows();
  const found = windows.find(win => win.getTitle() === 'Proactive Learning');
  return found ?? null;
}

function recordProactiveFrame(args: { action: string; timestamp: number; payload: unknown }): {
  success: boolean;
  frameId?: string;
  jsonPath?: string;
  error?: string;
} {
  const framesDir = getFramesDir();
  ensureDir(framesDir);
  ensureDir(path.dirname(getFramesPath()));

  const frameId = `frame-${args.timestamp}-${args.action}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const jsonPath = path.join(framesDir, `${frameId}.json`);
  const framePayload: ProactiveLearningFramePayload = {
    id: frameId,
    timestamp: args.timestamp,
    action: args.action,
    payload: args.payload ?? null,
    recordedAt: new Date().toISOString(),
  };

  try {
    fs.writeFileSync(jsonPath, JSON.stringify(framePayload, null, 2), 'utf8');
    const summary: ProactiveLearningFrameSummary = {
      id: frameId,
      timestamp: args.timestamp,
      action: args.action,
      jsonPath,
    };
    fs.appendFileSync(getFramesPath(), `${JSON.stringify(summary)}\n`, 'utf8');
    return { success: true, frameId, jsonPath };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to write proactive frame',
    };
  }
}

function listProactiveFrames(
  limit: number,
  offset: number,
  tail: boolean
): { total: number; frames: ProactiveLearningFrameSummary[] } {
  const framesPath = getFramesPath();
  if (!fs.existsSync(framesPath)) return { total: 0, frames: [] };
  const raw = fs.readFileSync(framesPath, 'utf8');
  const frames: ProactiveLearningFrameSummary[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed.timestamp !== 'number') continue;
      if (typeof parsed.action !== 'string') continue;
      if (typeof parsed.id !== 'string') continue;
      if (typeof parsed.jsonPath !== 'string') continue;
      frames.push({
        id: parsed.id,
        timestamp: parsed.timestamp,
        action: parsed.action,
        jsonPath: parsed.jsonPath,
      });
    } catch {
      // Ignore malformed entries
    }
  }
  const sorted = frames.sort((a, b) => a.timestamp - b.timestamp);
  const total = sorted.length;
  if (total === 0) return { total: 0, frames: [] };
  if (tail) {
    const start = Math.max(0, total - limit);
    return { total, frames: sorted.slice(start) };
  }
  const safeOffset = Math.max(0, Math.min(offset, total));
  return { total, frames: sorted.slice(safeOffset, safeOffset + limit) };
}

function getProactiveHistory(): { total: number; history: ProactiveLearningFramePayload[] } {
  const framesPath = getFramesPath();
  if (!fs.existsSync(framesPath)) return { total: 0, history: [] };
  const raw = fs.readFileSync(framesPath, 'utf8');
  const history: ProactiveLearningFramePayload[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line);
      const jsonPath = typeof parsed.jsonPath === 'string' ? parsed.jsonPath : null;
      if (!jsonPath || !fs.existsSync(jsonPath)) continue;
      const payloadRaw = fs.readFileSync(jsonPath, 'utf8');
      const payload = JSON.parse(payloadRaw);
      if (payload && typeof payload.timestamp === 'number') {
        history.push(payload);
      }
    } catch {
      // Ignore malformed entries
    }
  }
  const sorted = history.sort((a, b) => a.timestamp - b.timestamp);
  return { total: sorted.length, history: sorted };
}

function getFramesPath(): string {
  const logsDir = resolveLogsRoot();
  return path.join(logsDir, 'proactive-learning', 'frames.jsonl');
}

function getFramesDir(): string {
  const logsDir = resolveLogsRoot();
  return path.join(logsDir, 'proactive-learning', 'frames');
}

function ensureDir(targetPath: string): void {
  if (!fs.existsSync(targetPath)) {
    fs.mkdirSync(targetPath, { recursive: true });
  }
}

function isDevMode(): boolean {
  const execPath = process.execPath || process.argv[0] || '';
  if (process.env.NODE_ENV === 'production') return false;
  if (process.env.NODE_ENV === 'development') return true;
  if (execPath.includes('.app/Contents/MacOS/')) return false;
  if (execPath.includes('dist-electron') || execPath.includes('node_modules/.bin/electron'))
    return true;
  return true;
}

function resolveUserDataRoot(): string {
  // Use Electron's app.getPath which respects app.setName() from main.ts
  return app.getPath('userData');
}

function resolveLogsRoot(): string {
  const baseDir = resolveUserDataRoot();
  if (path.basename(baseDir) === 'logs') {
    return baseDir;
  }
  return path.join(baseDir, 'logs');
}

function expandHomeDir(inputPath: string): string {
  if (inputPath.startsWith('~/')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}
