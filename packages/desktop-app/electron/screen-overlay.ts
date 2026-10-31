import { BrowserWindow, app, ipcMain, screen, shell } from 'electron';
import log from 'electron-log/main';
import * as path from 'path';

import type { ScreenOverlayState } from '../shared/native/screen-overlay';

interface BorderBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  action?: 'view' | 'click' | 'type';
  toolName?: string;
  duration?: number;
}

interface CursorPosition {
  x: number;
  y: number;
  durationMs?: number;
}

interface ScreenOverlayWindowState {
  displayId: number;
  window: BrowserWindow;
  lastBroadcastStateKey: string | null;
}

interface ScreenOverlayManagerState {
  windows: Map<number, ScreenOverlayWindowState>;
  currentState: ScreenOverlayState | null;
  borderVisibleUntil: number;
  borderHideTimer: NodeJS.Timeout | null;
  syncInFlight: Promise<void> | null;
  handlersRegistered: boolean;
  displayListenersRegistered: boolean;
}

const state: ScreenOverlayManagerState = {
  windows: new Map(),
  currentState: null,
  borderVisibleUntil: 0,
  borderHideTimer: null,
  syncInFlight: null,
  handlersRegistered: false,
  displayListenersRegistered: false,
};

const shouldLogRendererMessage = (level: number, message: string): boolean => {
  if (message.includes('Electron Security Warning (Insecure Content-Security-Policy)')) {
    return false;
  }
  if (level >= 1) {
    return true;
  }
  return message.includes('Error');
};

const logRendererConsoleMessage = (
  label: string,
  level: number,
  message: string,
  line: number,
  sourceId: string
): void => {
  const formatted = `[ScreenOverlay:${label}] ${message} (${sourceId}:${line})`;
  if (level >= 2) {
    log.error(formatted);
    return;
  }
  if (level === 1) {
    log.warn(formatted);
    return;
  }
  log.info(formatted);
};

const attachOverlayDiagnostics = (window: BrowserWindow, label: string): void => {
  window.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (!message || !shouldLogRendererMessage(level, message)) {
      return;
    }
    logRendererConsoleMessage(label, level, message, line, sourceId);
  });

  window.webContents.on('render-process-gone', (_event, details) => {
    log.error(
      `[ScreenOverlay] ${label} render process gone (reason=${details.reason}, exitCode=${details.exitCode})`
    );
  });

  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) {
      return;
    }
    log.error(
      `[ScreenOverlay] ${label} did-fail-load (${errorCode}) ${errorDescription} @ ${validatedURL}`
    );
  });
};

const isAllowedOverlayRoute = (targetUrl: string, routeFile: string): boolean => {
  if (!targetUrl) {
    return false;
  }
  const normalizedRoute = routeFile.toLowerCase();
  try {
    const parsed = new URL(targetUrl);
    const pathname = decodeURIComponent(parsed.pathname).toLowerCase();
    return pathname.endsWith(`/${normalizedRoute}`) || pathname.endsWith(normalizedRoute);
  } catch {
    return targetUrl.toLowerCase().includes(normalizedRoute);
  }
};

const installOverlayNavigationGuard = (
  window: BrowserWindow,
  label: string,
  routeFile: string
): void => {
  const guardKey = '__aglitScreenOverlayNavigationGuardInstalled';
  const guardState = window.webContents as unknown as Record<string, unknown>;
  if (guardState[guardKey]) {
    return;
  }
  guardState[guardKey] = true;

  window.webContents.setWindowOpenHandler(details => {
    if (details.url) {
      void shell.openExternal(details.url).catch(() => undefined);
    }
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, targetUrl) => {
    if (isAllowedOverlayRoute(targetUrl, routeFile)) {
      return;
    }
    event.preventDefault();
    if (targetUrl) {
      log.warn(`[ScreenOverlay] Blocked in-window navigation for ${label}: ${targetUrl}`);
      void shell.openExternal(targetUrl).catch(() => undefined);
    }
  });
};

const getOverlayAlwaysOnTopLevel = (): 'screen-saver' | 'floating' =>
  process.platform === 'win32' ? 'screen-saver' : 'floating';

const getPreloadPath = (): string => path.join(__dirname, 'preload-screen-overlay.js');

const getScreenOverlayUrl = (): string => {
  if (!app.isPackaged) {
    const devServerUrl =
      process.env.VITE_DEV_SERVER_URL ||
      `http://localhost:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`;
    return `${devServerUrl}/screen-overlay.html`;
  }
  const serverPort = parseInt(process.env.SERVER_PORT || '49117', 10);
  return `http://localhost:${serverPort}/screen-overlay.html`;
};

const getOverlayStateKey = (overlayState: ScreenOverlayState | null): string =>
  overlayState ? JSON.stringify(overlayState) : '__cleared__';

const broadcastOverlayState = (): void => {
  const nextStateKey = getOverlayStateKey(state.currentState);
  for (const windowState of state.windows.values()) {
    const { window } = windowState;
    if (window.isDestroyed()) {
      continue;
    }
    if (windowState.lastBroadcastStateKey === nextStateKey) {
      continue;
    }
    if (state.currentState) {
      window.webContents.send('screen-overlay:set-state', state.currentState);
    } else {
      window.webContents.send('screen-overlay:clear-state');
    }
    windowState.lastBroadcastStateKey = nextStateKey;
  }
};

const hideWindowsIfIdle = (): void => {
  if (state.currentState || Date.now() < state.borderVisibleUntil) {
    return;
  }
  for (const { window } of state.windows.values()) {
    if (!window.isDestroyed() && window.isVisible()) {
      window.hide();
    }
  }
};

const scheduleBorderIdleHide = (): void => {
  if (state.borderHideTimer) {
    clearTimeout(state.borderHideTimer);
    state.borderHideTimer = null;
  }
  if (state.currentState) {
    return;
  }
  const delay = Math.max(0, state.borderVisibleUntil - Date.now());
  if (delay === 0) {
    hideWindowsIfIdle();
    return;
  }
  state.borderHideTimer = setTimeout(() => {
    state.borderHideTimer = null;
    hideWindowsIfIdle();
  }, delay);
};

const showAllWindows = (): void => {
  const level = getOverlayAlwaysOnTopLevel();
  if (process.platform === 'darwin' && app.dock && typeof app.dock.show === 'function') {
    app.dock.show();
  }
  for (const { window } of state.windows.values()) {
    if (window.isDestroyed()) {
      continue;
    }
    window.setAlwaysOnTop(true, level);
    if (!window.isVisible()) {
      window.showInactive();
    } else {
      window.moveTop();
    }
  }
};

const createScreenOverlayWindow = async (displayId: number): Promise<BrowserWindow> => {
  const display = screen.getAllDisplays().find(candidate => candidate.id === displayId);
  if (!display) {
    throw new Error(`Display ${displayId} not found`);
  }

  const overlayWindow = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    focusable: false,
    fullscreenable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  });

  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  overlayWindow.setAlwaysOnTop(true, getOverlayAlwaysOnTopLevel());
  overlayWindow.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    // Prevent macOS from transforming the app into an accessory/UIElement app,
    // which drops the dock icon when the main window blurs.
    skipTransformProcessType: true,
  });
  attachOverlayDiagnostics(overlayWindow, `display-${displayId}`);
  installOverlayNavigationGuard(overlayWindow, `display-${displayId}`, 'screen-overlay.html');

  overlayWindow.on('closed', () => {
    state.windows.delete(displayId);
  });

  overlayWindow.on('ready-to-show', () => {
    if (state.currentState || Date.now() < state.borderVisibleUntil) {
      overlayWindow.showInactive();
    }
  });

  overlayWindow.webContents.on('did-finish-load', () => {
    if (overlayWindow.isDestroyed()) {
      return;
    }
    const windowState = state.windows.get(displayId);
    if (windowState) {
      windowState.lastBroadcastStateKey = null;
    }
    broadcastOverlayState();
  });

  await overlayWindow.loadURL(getScreenOverlayUrl());
  return overlayWindow;
};

const closeOrphanOverlayWindows = (): void => {
  const trackedWindows = new Set(Array.from(state.windows.values()).map(entry => entry.window));
  for (const window of BrowserWindow.getAllWindows()) {
    if (trackedWindows.has(window)) {
      continue;
    }
    if (window.isDestroyed()) {
      continue;
    }
    if (window.getTitle() !== 'Screen Overlay') {
      continue;
    }
    try {
      window.close();
    } catch {
      // Ignore close errors while sweeping leaked overlay windows.
    }
  }
};

const syncWindowsToDisplaysInternal = async (): Promise<void> => {
  const displays = screen.getAllDisplays();
  const desiredIds = new Set(displays.map(display => display.id));

  for (const [displayId, windowState] of state.windows.entries()) {
    if (!desiredIds.has(displayId) || windowState.window.isDestroyed()) {
      try {
        if (!windowState.window.isDestroyed()) {
          windowState.window.close();
        }
      } catch {
        // Ignore close errors during display teardown.
      }
      state.windows.delete(displayId);
    }
  }

  for (const display of displays) {
    const existing = state.windows.get(display.id);
    if (existing && !existing.window.isDestroyed()) {
      existing.window.setBounds(display.bounds);
      continue;
    }
    const overlayWindow = await createScreenOverlayWindow(display.id);
    state.windows.set(display.id, {
      displayId: display.id,
      window: overlayWindow,
      lastBroadcastStateKey: null,
    });
  }

  closeOrphanOverlayWindows();
};

const syncWindowsToDisplays = async (): Promise<void> => {
  if (state.syncInFlight) {
    await state.syncInFlight;
    return;
  }

  state.syncInFlight = syncWindowsToDisplaysInternal().finally(() => {
    state.syncInFlight = null;
  });

  await state.syncInFlight;
};

const ensureWindows = async (): Promise<void> => {
  await syncWindowsToDisplays();
};

const broadcastDrawBorder = async (bounds: BorderBounds): Promise<void> => {
  await ensureWindows();
  const duration = Math.max(500, bounds.duration ?? 3000);
  state.borderVisibleUntil = Math.max(state.borderVisibleUntil, Date.now() + duration + 250);
  showAllWindows();
  for (const { window } of state.windows.values()) {
    if (!window.isDestroyed()) {
      window.webContents.send('screen-overlay:draw-border', bounds);
    }
  }
  scheduleBorderIdleHide();
};

const broadcastClearBorders = (): void => {
  state.borderVisibleUntil = 0;
  for (const { window } of state.windows.values()) {
    if (!window.isDestroyed()) {
      window.webContents.send('screen-overlay:clear-borders');
    }
  }
  scheduleBorderIdleHide();
};

const broadcastCursorMove = async (position: CursorPosition): Promise<void> => {
  await ensureWindows();
  const durationMs = Math.max(150, position.durationMs ?? 260);
  state.borderVisibleUntil = Math.max(state.borderVisibleUntil, Date.now() + durationMs + 400);
  showAllWindows();
  for (const { displayId, window } of state.windows.values()) {
    if (!window.isDestroyed()) {
      const display = screen.getAllDisplays().find(candidate => candidate.id === displayId);
      if (!display) {
        continue;
      }
      const localPosition = {
        ...position,
        x: position.x - display.bounds.x,
        y: position.y - display.bounds.y,
      };
      window.webContents.send('screen-overlay:cursor-move', localPosition);
    }
  }
  scheduleBorderIdleHide();
};

const broadcastCursorClick = async (position: CursorPosition): Promise<void> => {
  await ensureWindows();
  state.borderVisibleUntil = Math.max(state.borderVisibleUntil, Date.now() + 1200);
  showAllWindows();
  for (const { displayId, window } of state.windows.values()) {
    if (!window.isDestroyed()) {
      const display = screen.getAllDisplays().find(candidate => candidate.id === displayId);
      if (!display) {
        continue;
      }
      const localPosition = {
        ...position,
        x: position.x - display.bounds.x,
        y: position.y - display.bounds.y,
      };
      window.webContents.send('screen-overlay:cursor-click', localPosition);
    }
  }
  scheduleBorderIdleHide();
};

export function isScreenOverlayVisible(): boolean {
  if (state.currentState) {
    return true;
  }
  if (Date.now() < state.borderVisibleUntil) {
    return true;
  }
  for (const { window } of state.windows.values()) {
    if (!window.isDestroyed() && window.isVisible()) {
      return true;
    }
  }
  return false;
}

export function setupScreenOverlayHandlers(): void {
  if (state.handlersRegistered) {
    return;
  }
  state.handlersRegistered = true;

  ipcMain.handle(
    'screen-overlay:set-state',
    async (_event, nextState: ScreenOverlayState | null) => {
      state.currentState = nextState;
      log.info('[ScreenOverlay] set-state', nextState);
      await ensureWindows();
      broadcastOverlayState();
      if (state.currentState) {
        showAllWindows();
      } else {
        scheduleBorderIdleHide();
        hideWindowsIfIdle();
      }
      return { success: true };
    }
  );

  ipcMain.handle('screen-overlay:clear-state', async () => {
    state.currentState = null;
    log.info('[ScreenOverlay] clear-state');
    // Avoid eagerly creating transparent overlay windows when the app is just
    // clearing state on startup. Only fan out if windows already exist.
    if (state.windows.size > 0) {
      await ensureWindows();
      broadcastOverlayState();
    }
    scheduleBorderIdleHide();
    hideWindowsIfIdle();
    return { success: true };
  });

  ipcMain.handle('screen-overlay:get-state', () => state.currentState);

  ipcMain.handle('avatar-mode:draw-border', async (_event, bounds: BorderBounds) => {
    await broadcastDrawBorder(bounds);
    return { success: true };
  });

  ipcMain.handle('avatar-mode:clear-borders', async () => {
    broadcastClearBorders();
    return { success: true };
  });

  ipcMain.handle('avatar-mode:cursor-move', async (_event, position: CursorPosition) => {
    await broadcastCursorMove(position);
    return { success: true };
  });

  ipcMain.handle('avatar-mode:cursor-click', async (_event, position: CursorPosition) => {
    await broadcastCursorClick(position);
    return { success: true };
  });

  if (state.displayListenersRegistered) {
    return;
  }
  state.displayListenersRegistered = true;

  const handleDisplayChange = () => {
    void ensureWindows()
      .then(() => {
        broadcastOverlayState();
        if (state.currentState || Date.now() < state.borderVisibleUntil) {
          showAllWindows();
        } else {
          hideWindowsIfIdle();
        }
      })
      .catch(error => {
        log.error('[ScreenOverlay] Failed to sync overlay windows after display change', error);
      });
  };

  screen.on('display-added', handleDisplayChange);
  screen.on('display-removed', handleDisplayChange);
  screen.on('display-metrics-changed', handleDisplayChange);
}
