/**
 * Avatar Overlay Module
 *
 * Manages multiple floating avatar overlay windows that appear on top of all applications.
 * Features:
 * - Multiple windows: One per session, keyed by sessionId
 * - Focus tracking: Only the focused window receives microphone input
 * - Dynamic resize: Windows can expand/contract for dialog panels
 */

import { BrowserWindow, ipcMain, screen, app, shell, type WebContents } from 'electron';
import log from 'electron-log/main';
import * as path from 'path';

import type { ApiAgent } from '../../runtime-ui/src/types/api';

type AgentConfig = ApiAgent & {
  greetingPhrases?: string[];
  successCriteria?: string;
  failureCriteria?: string;
  scope?: 'local' | 'personal' | 'team' | 'organization';
  apiKeys?: Array<{ id?: string; name?: string }>;
};

// Mode for the overlay window (text = text only, voice = avatar mode)
type OverlayMode = 'text' | 'voice';

// State for a single avatar overlay window
interface AvatarWindowState {
  window: BrowserWindow;
  agentId: string;
  sessionId: string | null; // null when session not yet created
  windowKey: string; // stable key for the window (agentId-based when no sessionId)
  position: { x: number; y: number };
  size: { width: number; height: number };
  mode: OverlayMode;
  sessionContext?: string | null; // Optional builder/system context for new sessions
  summonMessage?: string; // Wake word message to dispatch (stored for getState fallback)
  skipIntroPhrase?: boolean; // Skip intro phrase on load
  hideLiveStreams?: boolean; // Hide live stream previews in this overlay session
  wakeWordDetected?: boolean; // Trigger wake word UI affordances in overlay
  streamDockWindow?: BrowserWindow | null; // Companion window for live streams (right side)
  streamDockPayload?: {
    streams: Array<{ streamId: string; type: string; title?: string }>;
    streamData?: Record<string, unknown>;
  } | null;
  dialogPanelWindow?: BrowserWindow | null; // Companion window for expanded dialogs (left side)
  stickyChatWindow?: boolean; // Whether this overlay should stay always-on-top
}

// Queued event for when overlay window is being recreated
interface QueuedEvent {
  eventType: string;
  payload: unknown;
  timestamp: number;
}

// Global state for all overlay windows
interface SessionOverlayManagerState {
  windows: Map<string, AvatarWindowState>; // keyed by windowKey
  focusedWindowKey: string | null; // which window has focus (gets mic input)
  nextWindowOffset: number; // offset for cascading new windows
  preloadedWindows: BrowserWindow[]; // pool of preloaded windows for instant opening
  preloadPromise: Promise<void> | null; // tracks preloading state
  eventQueue: Map<string, QueuedEvent[]>; // queued events for sessions without active windows
}

interface OverlayDragState {
  startCursorX: number;
  startCursorY: number;
  startWindowX: number;
  startWindowY: number;
}

const state: SessionOverlayManagerState = {
  windows: new Map(),
  focusedWindowKey: null,
  nextWindowOffset: 0,
  preloadedWindows: [],
  preloadPromise: null,
  eventQueue: new Map(),
};

/** Only live windows registered to the canonical chat overlay owner can request native voice. */
export function isSessionOverlayVoiceWebContents(contents: WebContents): boolean {
  return [...state.windows.values()].some(entry =>
    [entry.window, entry.dialogPanelWindow].some(window =>
      Boolean(window && !window.isDestroyed() && window.webContents === contents)
    )
  );
}

const overlayDragStateByWebContentsId = new Map<number, OverlayDragState>();

// How long to keep queued events (30 seconds) - if window doesn't show up, discard
const EVENT_QUEUE_TTL_MS = 30000;

// Target pool size - keep this many windows preloaded
// Each window uses ~50MB. Set to 0 to disable preloading.
const PRELOAD_POOL_SIZE = 1;
// Warm the overlay after the main renderer is ready so window creation is instant without
// competing with the critical desktop startup path.
const DEFERRED_PRELOAD_DELAY_MS = 1500;
// A click should only briefly yield to a nearly-finished preload. The old three-second wait
// compounded with a cold load and produced the observed 5-8 second launch delay.
const PRELOAD_CLICK_GRACE_MS = 250;

// Note: Dialog panels are now per-window (stored in AvatarWindowState.dialogPanelWindow)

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
  const formatted = `[Renderer:${label}] ${message} (${sourceId}:${line})`;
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
      `[SessionOverlay] ${label} render process gone (reason=${details.reason}, exitCode=${details.exitCode})`
    );
  });

  window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    if (errorCode === -3) {
      return;
    }
    log.error(
      `[SessionOverlay] ${label} did-fail-load (${errorCode}) ${errorDescription} @ ${validatedURL}`
    );
  });

  window.webContents.on(
    'did-fail-provisional-load',
    (_event, errorCode, errorDescription, validatedURL) => {
      if (errorCode === -3) {
        return;
      }
      log.error(
        `[SessionOverlay] ${label} did-fail-provisional-load (${errorCode}) ${errorDescription} @ ${validatedURL}`
      );
    }
  );

  window.on('unresponsive', () => {
    log.error(`[SessionOverlay] ${label} became unresponsive`);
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
  const guardKey = '__aglitOverlayNavigationGuardInstalled';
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
      log.warn(`[SessionOverlay] Blocked in-window navigation for ${label}: ${targetUrl}`);
      void shell.openExternal(targetUrl).catch(() => undefined);
    }
  });
};

// Window dimensions
const AVATAR_WINDOW_WIDTH = 480;
const AVATAR_WINDOW_HEIGHT = 540;
const CHAT_WINDOW_HEIGHT = 600; // Taller for chat mode
const AVATAR_WINDOW_MARGIN = 80; // Large margin to avoid taskbar/dock and ensure visibility
const WINDOW_CASCADE_OFFSET = 30; // Offset each new window by this amount

// Expanded width when dialog panel is visible
const AVATAR_WINDOW_EXPANDED_WIDTH = 460;

// Stream dock window dimensions (vertical stack on LEFT of main overlay)
const STREAM_DOCK_WIDTH = 240; // Width to match preview aspect ratio (16:9 at ~135px height)
const STREAM_DOCK_GAP = 8; // Gap between stream dock and main overlay

// Dialog panel dimensions (appears to the LEFT of stream dock, or LEFT of main if no streams)
const DIALOG_PANEL_WIDTH = 480; // Wide enough for expanded live streams
const DIALOG_PANEL_GAP = 8; // Gap between panels

const getOverlayAlwaysOnTopLevel = (): 'screen-saver' | 'floating' =>
  process.platform === 'win32' ? 'screen-saver' : 'floating';

const isStickyChatWindowEnabled = (windowState: AvatarWindowState | null | undefined): boolean =>
  windowState?.stickyChatWindow !== false;

const applyAlwaysOnTop = (window: BrowserWindow | null | undefined, enabled: boolean): void => {
  if (!window || window.isDestroyed()) {
    return;
  }
  if (enabled) {
    window.setAlwaysOnTop(true, getOverlayAlwaysOnTopLevel());
    return;
  }
  window.setAlwaysOnTop(false);
};

const applyStickyChatWindowState = (windowState: AvatarWindowState, enabled: boolean): void => {
  windowState.stickyChatWindow = enabled;
  applyAlwaysOnTop(windowState.window, enabled);
  applyAlwaysOnTop(windowState.streamDockWindow ?? null, enabled);
  applyAlwaysOnTop(windowState.dialogPanelWindow ?? null, enabled);
};

const removeWindowStateForWindow = (targetWindow: BrowserWindow): string | null => {
  for (const [key, ws] of state.windows.entries()) {
    if (ws.window !== targetWindow) {
      continue;
    }
    state.windows.delete(key);
    if (state.focusedWindowKey === key) {
      state.focusedWindowKey = null;
    }
    return key;
  }
  return null;
};

const cleanupDestroyedOverlayState = (): void => {
  for (const [key, ws] of state.windows.entries()) {
    if (isOverlayWindowUsable(ws.window)) {
      continue;
    }
    state.windows.delete(key);
    if (state.focusedWindowKey === key) {
      state.focusedWindowKey = null;
    }
  }
  state.preloadedWindows = state.preloadedWindows.filter(w => !w.isDestroyed());
};

export function sweepOrphanOverlayWindows(): {
  closedOrphans: number;
  removedStateEntries: number;
} {
  const before = state.windows.size;
  cleanupDestroyedOverlayState();
  const removedStateEntries = Math.max(0, before - state.windows.size);

  const trackedIds = new Set<number>();
  for (const ws of state.windows.values()) {
    if (!ws.window.isDestroyed()) {
      trackedIds.add(ws.window.webContents.id);
    }
  }
  for (const preloadWindow of state.preloadedWindows) {
    if (!preloadWindow.isDestroyed()) {
      trackedIds.add(preloadWindow.webContents.id);
    }
  }

  let closedOrphans = 0;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) {
      continue;
    }
    const currentUrl = win.webContents.getURL();
    if (!isAllowedOverlayRoute(currentUrl, 'session-overlay.html')) {
      continue;
    }
    if (trackedIds.has(win.webContents.id)) {
      continue;
    }
    try {
      win.close();
      closedOrphans += 1;
    } catch {
      // Ignore close errors for already-tearing-down windows.
    }
  }

  return { closedOrphans, removedStateEntries };
}

const buildUninitializedOverlayState = () => ({
  isActive: false,
  isPreloaded: true,
  agentId: null,
  sessionId: null,
  mode: undefined as 'text' | 'voice' | undefined,
  position: { x: -1, y: -1 },
  isFocused: false,
  windowCount: state.windows.size,
});

/**
 * Get the preload script path for avatar overlay
 */
function getPreloadPath(): string {
  return path.join(__dirname, 'preload-session-overlay.js');
}

/**
 * Get the HTML path for avatar overlay
 */
function getAvatarHtmlPath(): string {
  const isDev = !app.isPackaged;
  if (isDev) {
    return path.join(__dirname, '..', 'session-overlay.html');
  }
  return path.join(__dirname, '..', 'session-overlay.html');
}

/**
 * Calculate position for a new avatar window (bottom right corner)
 * Stream dock appears to the LEFT of main, dialog panel further LEFT
 */
function getNextWindowPosition(): { x: number; y: number } {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.workAreaSize;
  const { x: workAreaX, y: workAreaY } = primaryDisplay.workArea;

  // Position main window at the right edge with small margin
  const rightMargin = 20;
  const baseX = workAreaX + width - AVATAR_WINDOW_WIDTH - rightMargin;
  // Position window so bottom edge is close to screen bottom
  const bottomMargin = 10;
  const baseY = workAreaY + height - AVATAR_WINDOW_HEIGHT - bottomMargin;

  // Cascade windows diagonally
  const offset = state.nextWindowOffset * WINDOW_CASCADE_OFFSET;
  state.nextWindowOffset = (state.nextWindowOffset + 1) % 5; // Reset after 5 windows

  return {
    x: baseX - offset,
    y: baseY - offset,
  };
}

// Counter for generating unique pending window keys
let pendingWindowCounter = 0;

/**
 * Generate a window key from agentId and optional sessionId
 * For pending windows (no sessionId), generates a unique key to allow multiple windows per agent
 */
function generateWindowKey(agentId: string, sessionId: string | null): string {
  if (sessionId) {
    return sessionId;
  }
  // Generate unique key for pending windows to allow multiple windows per agent
  pendingWindowCounter++;
  return `pending:${agentId}:${pendingWindowCounter}`;
}

/**
 * Create an avatar overlay window for a session
 */
function createAvatarWindow(
  windowKey: string,
  agentId: string,
  position?: { x: number; y: number }
): BrowserWindow {
  const pos = position ?? getNextWindowPosition();

  const avatarWindow = new BrowserWindow({
    width: AVATAR_WINDOW_WIDTH,
    height: AVATAR_WINDOW_HEIGHT,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    focusable: true,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    hasShadow: false,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  });

  const alwaysOnTopLevel = getOverlayAlwaysOnTopLevel();
  avatarWindow.setAlwaysOnTop(true, alwaysOnTopLevel);
  avatarWindow.setIgnoreMouseEvents(false);

  attachOverlayDiagnostics(avatarWindow, 'overlay');
  installOverlayNavigationGuard(avatarWindow, 'overlay', 'session-overlay.html');

  const resolveCurrentWindowState = (): { key: string; state: AvatarWindowState | null } => {
    for (const [key, ws] of state.windows.entries()) {
      if (ws.window === avatarWindow) {
        return { key, state: ws };
      }
    }
    return { key: windowKey, state: state.windows.get(windowKey) ?? null };
  };

  // Track focus changes for microphone routing
  // Send events to renderer so it can pause/resume voice recording
  avatarWindow.on('focus', () => {
    const resolved = resolveCurrentWindowState();
    const activeWindowKey = resolved.key;
    state.focusedWindowKey = activeWindowKey;

    // Notify other windows they lost focus
    for (const [key, ws] of state.windows) {
      if (key !== activeWindowKey && !ws.window.isDestroyed()) {
        ws.window.webContents.send('session-overlay:focus', { focused: false });
      }
    }

    // Bring focused window and its companions to top
    const windowState = resolved.state;

    if (!avatarWindow.isDestroyed()) {
      avatarWindow.webContents.send('session-overlay:focus', { focused: true });
    }

    // Toggle alwaysOnTop to force z-order refresh on macOS
    console.log(
      '[SessionOverlay] Focus handler - windowState:',
      !!windowState,
      'streamDock:',
      !!windowState?.streamDockWindow
    );
    const stickyEnabled = isStickyChatWindowEnabled(windowState);
    if (windowState?.streamDockWindow && !windowState.streamDockWindow.isDestroyed()) {
      const dock = windowState.streamDockWindow;
      if (stickyEnabled) {
        console.log('[SessionOverlay] Raising stream dock to top');
        dock.setAlwaysOnTop(false);
        dock.setAlwaysOnTop(true, alwaysOnTopLevel);
      }
    } else if (windowState?.streamDockPayload?.streams?.length) {
      console.log('[SessionOverlay] No stream dock found - recreating');
      showStreamDock(
        windowState.windowKey,
        windowState.streamDockPayload.streams,
        windowState.streamDockPayload.streamData
      );
    } else {
      console.log('[SessionOverlay] No stream dock found for this window');
    }
    if (
      stickyEnabled &&
      windowState?.dialogPanelWindow &&
      !windowState.dialogPanelWindow.isDestroyed()
    ) {
      const dialog = windowState.dialogPanelWindow;
      dialog.setAlwaysOnTop(false);
      dialog.setAlwaysOnTop(true, alwaysOnTopLevel);
    }
    if (stickyEnabled && !avatarWindow.isDestroyed()) {
      avatarWindow.setAlwaysOnTop(false);
      avatarWindow.setAlwaysOnTop(true, alwaysOnTopLevel);
    }
  });

  avatarWindow.on('blur', () => {
    const resolved = resolveCurrentWindowState();
    const activeWindowKey = resolved.key;

    // Only clear if this window was the focused one
    if (state.focusedWindowKey === activeWindowKey) {
      // Don't immediately clear - another overlay might be getting focus
      setTimeout(() => {
        // Check if any overlay window is now focused
        let anyFocused = false;
        for (const [key, ws] of state.windows) {
          if (!ws.window.isDestroyed() && ws.window.isFocused()) {
            state.focusedWindowKey = key;
            anyFocused = true;
            break;
          }
        }
        if (!anyFocused) {
          state.focusedWindowKey = null;
          // No overlay is focused (focus went to another app like Terminal)
          // Do NOT notify the window - it should keep listening
          // Only send focused:false when ANOTHER overlay window gains focus
        }
      }, 100);
    }
  });

  // Track position changes
  avatarWindow.on('moved', () => {
    const windowState = state.windows.get(windowKey);
    if (windowState) {
      const [x, y] = avatarWindow.getPosition();
      windowState.position = { x, y };
    }
  });

  // Clean up on close
  avatarWindow.on('closed', () => {
    const removedKey = removeWindowStateForWindow(avatarWindow) ?? windowKey;
    console.log(`[SessionOverlay] Window closed: ${removedKey}`);
  });

  return avatarWindow;
}

function revealOverlayWindow(window: BrowserWindow, options?: { focus?: boolean }): void {
  const shouldFocus = options?.focus === true;

  if (window.isDestroyed()) {
    return;
  }

  if (window.isMinimized()) {
    window.restore();
  }

  if (shouldFocus) {
    if (!window.isVisible()) {
      window.show();
    }
    window.focus();
    return;
  }

  if (!window.isVisible()) {
    window.showInactive();
  } else {
    window.moveTop();
  }
}

/**
 * Preload overlay windows in the background for instant opening
 * Maintains a pool of PRELOAD_POOL_SIZE windows ready to use
 */
export async function preloadOverlayWindow(): Promise<void> {
  // Clean up any destroyed windows from the pool
  state.preloadedWindows = state.preloadedWindows.filter(w => !w.isDestroyed());

  // Don't preload if pool is full or already preloading
  if (state.preloadedWindows.length >= PRELOAD_POOL_SIZE || state.preloadPromise) {
    return;
  }

  const needed = PRELOAD_POOL_SIZE - state.preloadedWindows.length;
  console.log(`[SessionOverlay] Preloading ${needed} overlay window(s)...`);

  state.preloadPromise = (async () => {
    try {
      for (let i = 0; i < needed; i++) {
        const startTime = Date.now();
        const pos = getNextWindowPosition();
        const preloadWindow = new BrowserWindow({
          width: AVATAR_WINDOW_WIDTH,
          height: AVATAR_WINDOW_HEIGHT,
          x: pos.x,
          y: pos.y,
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          alwaysOnTop: true,
          skipTaskbar: true,
          resizable: true,
          hasShadow: false,
          show: false, // Hidden until needed
          focusable: false, // Preloaded windows must never steal focus while parked.
          webPreferences: {
            preload: getPreloadPath(),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false,
            webSecurity: true,
          },
        });

        preloadWindow.setIgnoreMouseEvents(false);
        installOverlayNavigationGuard(preloadWindow, 'preload', 'session-overlay.html');
        preloadWindow.on('show', () => {
          // Defensive guard: parked preload windows should stay hidden until promoted.
          if (state.preloadedWindows.includes(preloadWindow) && !preloadWindow.isDestroyed()) {
            preloadWindow.hide();
          }
        });

        // Load content - loadURL/loadFile already waits for initial load
        const isDev = !app.isPackaged;
        if (isDev) {
          const devServerUrl =
            process.env.VITE_DEV_SERVER_URL ||
            `http://localhost:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`;
          await preloadWindow.loadURL(`${devServerUrl}/session-overlay.html`);
        } else {
          // In production, load from Express server (HTML files are in dist/, not electron/)
          const serverPort = parseInt(process.env.SERVER_PORT || '49117');
          await preloadWindow.loadURL(`http://localhost:${serverPort}/session-overlay.html`);
        }
        // No need to wait for did-finish-load - loadURL/loadFile handles it

        // Check if window was destroyed while loading
        if (preloadWindow.isDestroyed()) {
          continue;
        }

        attachOverlayDiagnostics(preloadWindow, 'preload');

        // Don't set zoom here - it will be set based on mode when window is activated
        state.preloadedWindows.push(preloadWindow);
        console.log(
          `[SessionOverlay] Preloaded window ${state.preloadedWindows.length}/${PRELOAD_POOL_SIZE} in ${Date.now() - startTime}ms`
        );
      }
    } catch (error) {
      console.error('[SessionOverlay] Preload failed:', error);
    } finally {
      state.preloadPromise = null;
    }
  })();

  await state.preloadPromise;
}

/**
 * Enable avatar overlay for a session (sessionId is optional - can be set later)
 */
export async function enableSessionOverlay(
  mainWindow: BrowserWindow,
  agentId: string,
  sessionId: string | null = null,
  mode: OverlayMode = 'voice',
  agentName?: string,
  introductionPhrases?: string[],
  examplePhrases?: string[],
  skipIntroPhrase?: boolean,
  hideLiveStreams?: boolean,
  summonMessage?: string,
  wakeWordDetected?: boolean,
  agentConfig?: AgentConfig,
  sessionContext?: string | null
): Promise<{ success: boolean; error?: string; windowKey: string }> {
  try {
    const windowKey = generateWindowKey(agentId, sessionId);

    // Check if window already exists for this key
    const existing = state.windows.get(windowKey);
    if (existing && !isOverlayWindowUsable(existing.window)) {
      state.windows.delete(windowKey);
      try {
        existing.window.destroy();
      } catch {
        // Ignore destroy failures - window may already be torn down.
      }
    } else if (existing && !existing.window.isDestroyed()) {
      existing.mode = mode;
      existing.sessionContext = sessionContext ?? null;
      existing.summonMessage = summonMessage;
      existing.skipIntroPhrase = skipIntroPhrase;
      existing.hideLiveStreams = hideLiveStreams;
      existing.wakeWordDetected = wakeWordDetected;
      existing.window.webContents.send('session-overlay:init', {
        agentId,
        sessionId: existing.sessionId ?? sessionId,
        mode,
        agentName,
        introductionPhrases,
        examplePhrases,
        sessionContext: sessionContext ?? null,
        skipIntroPhrase,
        hideLiveStreams,
        summonMessage,
        wakeWordDetected,
        agentConfig,
      });
      // Keep existing overlays visible without stealing focus.
      existing.window.setIgnoreMouseEvents(false);
      revealOverlayWindow(existing.window);
      return { success: true, windowKey };
    }

    // Also check for pending window if sessionId provided (might need to update key)
    // Find first pending window for this agent that doesn't have a session yet
    if (sessionId) {
      for (const [pendingKey, ws] of state.windows) {
        if (ws.agentId === agentId && !ws.sessionId && !isOverlayWindowUsable(ws.window)) {
          state.windows.delete(pendingKey);
          try {
            ws.window.destroy();
          } catch {
            // Ignore destroy failures - window may already be torn down.
          }
          continue;
        }
        if (ws.agentId === agentId && !ws.sessionId && !ws.window.isDestroyed()) {
          // Update the existing pending window with the session ID
          ws.sessionId = sessionId;
          ws.windowKey = windowKey;
          ws.mode = mode;
          ws.sessionContext = sessionContext ?? null;
          ws.summonMessage = summonMessage;
          ws.skipIntroPhrase = skipIntroPhrase;
          ws.hideLiveStreams = hideLiveStreams;
          ws.wakeWordDetected = wakeWordDetected;
          state.windows.delete(pendingKey);
          state.windows.set(windowKey, ws);
          if (state.focusedWindowKey === pendingKey) {
            state.focusedWindowKey = windowKey;
          }
          // Notify the overlay of the session ID
          ws.window.webContents.send('session-overlay:session-updated', { sessionId });
          ws.window.webContents.send('session-overlay:init', {
            agentId,
            sessionId,
            mode,
            agentName,
            introductionPhrases,
            examplePhrases,
            sessionContext: sessionContext ?? null,
            skipIntroPhrase,
            hideLiveStreams,
            summonMessage,
            wakeWordDetected,
            agentConfig,
          });
          revealOverlayWindow(ws.window);
          console.log(`[SessionOverlay] Updated pending window with session: ${sessionId}`);
          return { success: true, windowKey };
        }
      }
    }

    // Each chat/speak click creates its own window - don't close existing ones
    // Multiple windows can coexist for the same agent

    let avatarWindow: BrowserWindow;
    let needsLoading = true;

    // Clean up destroyed windows from pool
    state.preloadedWindows = state.preloadedWindows.filter(w => !w.isDestroyed());

    // If preload is in progress and pool is empty, briefly yield for a nearly-ready window.
    // Never add seconds of blocking latency before taking the cold-load path.
    if (state.preloadedWindows.length === 0 && state.preloadPromise) {
      console.log('[SessionOverlay] Preload in progress, waiting...');
      const waitStart = Date.now();
      try {
        await Promise.race([
          state.preloadPromise,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('wait timeout')), PRELOAD_CLICK_GRACE_MS)
          ),
        ]);
        console.log(`[SessionOverlay] Preload wait completed in ${Date.now() - waitStart}ms`);
        // Re-filter after wait
        state.preloadedWindows = state.preloadedWindows.filter(w => !w.isDestroyed());
      } catch {
        console.log(`[SessionOverlay] Preload wait timed out after ${Date.now() - waitStart}ms`);
      }
    }

    // Use preloaded window from pool if available (much faster)
    if (state.preloadedWindows.length > 0) {
      console.log(
        `[SessionOverlay] Using preloaded window (${state.preloadedWindows.length} in pool), webContents:`,
        state.preloadedWindows.map(w => w.webContents?.id).join(', ')
      );
      avatarWindow = state.preloadedWindows.shift()!;
      console.log(
        `[SessionOverlay] Took window with webContents ${avatarWindow.webContents?.id}, pool now has:`,
        state.preloadedWindows.map(w => w.webContents?.id).join(', ') || 'empty'
      );
      const currentUrl = avatarWindow.webContents.getURL();
      needsLoading = !isAllowedOverlayRoute(currentUrl, 'session-overlay.html');
      avatarWindow.setIgnoreMouseEvents(false);
      avatarWindow.setFocusable(true);
      installOverlayNavigationGuard(avatarWindow, 'overlay-reused', 'session-overlay.html');

      // Immediately start refilling the pool - don't wait for window setup
      void preloadOverlayWindow();

      // Set up event handlers that were skipped during preload
      avatarWindow.on('focus', () => {
        state.focusedWindowKey = windowKey;
        console.log(`[SessionOverlay] Window focused: ${windowKey}`);
      });

      avatarWindow.on('blur', () => {
        if (state.focusedWindowKey === windowKey) {
          setTimeout(() => {
            let anyFocused = false;
            for (const [key, ws] of state.windows) {
              if (!ws.window.isDestroyed() && ws.window.isFocused()) {
                state.focusedWindowKey = key;
                anyFocused = true;
                break;
              }
            }
            if (!anyFocused) {
              state.focusedWindowKey = null;
            }
          }, 100);
        }
      });

      avatarWindow.on('moved', () => {
        const windowState = state.windows.get(windowKey);
        if (windowState) {
          const [wx, wy] = avatarWindow.getPosition();
          windowState.position = { x: wx, y: wy };
        }
      });

      avatarWindow.on('closed', () => {
        const removedKey = removeWindowStateForWindow(avatarWindow) ?? windowKey;
        console.log(`[SessionOverlay] Window closed: ${removedKey}`);
      });

      avatarWindow.setAlwaysOnTop(true, getOverlayAlwaysOnTopLevel());
    } else {
      // Create new window (slower path)
      avatarWindow = createAvatarWindow(windowKey, agentId);
    }

    // Store window state
    const [x, y] = avatarWindow.getPosition();
    const [width, height] = avatarWindow.getSize();
    console.log(
      `[SessionOverlay] Adding window to map: key=${windowKey}, webContents=${avatarWindow.webContents?.id}`
    );
    state.windows.set(windowKey, {
      window: avatarWindow,
      agentId,
      sessionId,
      windowKey,
      position: { x, y },
      size: { width, height },
      mode,
      sessionContext: sessionContext ?? null,
      summonMessage,
      skipIntroPhrase,
      hideLiveStreams,
      wakeWordDetected,
      stickyChatWindow: true,
    });
    console.log(
      `[SessionOverlay] Windows map now has ${state.windows.size} entries:`,
      Array.from(state.windows.entries())
        .map(([k, v]) => `${k}:${v.window.webContents?.id}`)
        .join(', ')
    );

    // Load content only if not using preloaded window
    if (needsLoading) {
      const isDev = !app.isPackaged;

      if (isDev) {
        const devServerUrl =
          process.env.VITE_DEV_SERVER_URL ||
          `http://localhost:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`;
        await avatarWindow.loadURL(`${devServerUrl}/session-overlay.html`);
      } else {
        // In production, load from Express server (HTML files are in dist/, not electron/)
        const serverPort = parseInt(process.env.SERVER_PORT || '49117');
        await avatarWindow.loadURL(`http://localhost:${serverPort}/session-overlay.html`);
      }
    }

    // Send initial state to the overlay immediately (no delay needed)
    avatarWindow.webContents.send('session-overlay:init', {
      agentId,
      sessionId, // may be null
      mode,
      agentName, // may be undefined, will be resolved from store or fetched
      introductionPhrases,
      examplePhrases,
      sessionContext: sessionContext ?? null,
      skipIntroPhrase, // Skip intro phrase when summoned via wake word with message
      hideLiveStreams,
      summonMessage, // Wake word message to dispatch immediately (avoids store sync timing issues)
      wakeWordDetected,
      agentConfig,
    });

    // Show the window without stealing focus; the overlay should only become
    // the focused window after the user explicitly interacts with it.
    revealOverlayWindow(avatarWindow);

    // Flush any queued events that arrived while window was being recreated
    const newWindowState = state.windows.get(windowKey);
    if (newWindowState) {
      flushQueuedEventsToWindow(windowKey, newWindowState);
      // Also check agentId queue in case events were queued by agent before session existed
      if (agentId !== windowKey) {
        const agentQueue = state.eventQueue.get(agentId);
        if (agentQueue && agentQueue.length > 0) {
          flushQueuedEventsToWindow(agentId, newWindowState);
        }
      }
    }

    console.log(
      `[SessionOverlay] Window created: ${windowKey} (sessionId: ${sessionId ?? 'pending'})`
    );

    // Ensure pool is being refilled (for non-pool window creation path)
    // Note: Already triggered earlier for pool path, but preload is idempotent
    void preloadOverlayWindow();

    return { success: true, windowKey };
  } catch (error) {
    console.error('[SessionOverlay] Failed to enable avatar overlay:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
      windowKey: '',
    };
  }
}

/**
 * Update session ID for a pending overlay window
 */
export function updateOverlaySession(agentId: string, sessionId: string): { success: boolean } {
  if (sessionId === agentId) {
    console.warn('[SessionOverlay] Ignoring updateOverlaySession with agentId as sessionId');
    return { success: false };
  }

  let pendingKey: string | null = null;
  let windowState: AvatarWindowState | null = null;

  for (const [key, stateEntry] of state.windows) {
    if (
      stateEntry.agentId === agentId &&
      !stateEntry.sessionId &&
      !stateEntry.window.isDestroyed()
    ) {
      pendingKey = key;
      windowState = stateEntry;
      break;
    }
  }

  if (!pendingKey || !windowState) {
    return { success: false };
  }

  const newKey = generateWindowKey(agentId, sessionId);
  windowState.sessionId = sessionId;
  windowState.windowKey = newKey;

  state.windows.delete(pendingKey);
  state.windows.set(newKey, windowState);

  if (state.focusedWindowKey === pendingKey) {
    state.focusedWindowKey = newKey;
  }

  windowState.window.webContents.send('session-overlay:session-updated', { sessionId });

  // Flush any queued events for this session that arrived before window was assigned
  flushQueuedEventsToWindow(newKey, windowState);
  // Also check events queued by agentId
  if (agentId !== newKey) {
    const agentQueue = state.eventQueue.get(agentId);
    if (agentQueue && agentQueue.length > 0) {
      flushQueuedEventsToWindow(agentId, windowState);
    }
  }
  // And events queued by sessionId directly
  if (sessionId !== newKey) {
    const sessionQueue = state.eventQueue.get(sessionId);
    if (sessionQueue && sessionQueue.length > 0) {
      flushQueuedEventsToWindow(sessionId, windowState);
    }
  }

  console.log(`[SessionOverlay] Session updated: ${pendingKey} -> ${newKey}`);
  return { success: true };
}

/**
 * Update mode (voice/text) for an overlay window.
 * Called when user toggles between voice and text mode within the overlay.
 */
export function updateOverlayMode(sessionIdOrKey: string, mode: OverlayMode): { success: boolean } {
  // Try direct key lookup first
  let windowState = state.windows.get(sessionIdOrKey);

  // If not found, search by sessionId
  if (!windowState) {
    for (const ws of state.windows.values()) {
      if (ws.sessionId === sessionIdOrKey) {
        windowState = ws;
        break;
      }
    }
  }

  if (!windowState || windowState.window.isDestroyed()) {
    console.log(`[SessionOverlay] updateOverlayMode: window not found for ${sessionIdOrKey}`);
    return { success: false };
  }

  const oldMode = windowState.mode;
  windowState.mode = mode;
  console.log(`[SessionOverlay] Mode updated for ${sessionIdOrKey}: ${oldMode} -> ${mode}`);

  return { success: true };
}

/**
 * Disable avatar overlay for a specific session or by window key
 * @param skipRestore - If true, don't send 'session-overlay:closed' event (X button behavior)
 */
export async function disableSessionOverlay(
  mainWindow: BrowserWindow,
  sessionIdOrKey?: string,
  options: { skipRestore?: boolean } = {}
): Promise<{ success: boolean }> {
  try {
    const closedInfo: { sessionId: string | null; agentId: string }[] = [];
    const closePromises: Promise<void>[] = [];

    // Helper to wait for window to actually close
    const waitForClose = (win: BrowserWindow): Promise<void> => {
      return new Promise(resolve => {
        if (win.isDestroyed()) {
          resolve();
          return;
        }
        win.once('closed', () => {
          resolve();
        });
        win.close();
      });
    };

    if (sessionIdOrKey) {
      console.log('[SessionOverlay] disableSessionOverlay looking for:', sessionIdOrKey);
      console.log(
        '[SessionOverlay] Current windows:',
        Array.from(state.windows.entries()).map(([k, ws]) => ({
          key: k,
          agentId: ws.agentId,
          sessionId: ws.sessionId,
        }))
      );

      // Try to find by exact key first
      let windowState = state.windows.get(sessionIdOrKey);

      // If not found, try to find by sessionId in window state
      if (!windowState) {
        for (const [_key, ws] of state.windows) {
          if (ws.sessionId === sessionIdOrKey) {
            windowState = ws;
            break;
          }
        }
      }

      // NOTE: Don't lookup by agentId here - that would close windows when ChatDialog
      // remounts (mode switch). Windows should only be closed by exact key or sessionId.

      console.log(
        '[SessionOverlay] Found window:',
        windowState
          ? {
              key: windowState.windowKey,
              agentId: windowState.agentId,
              sessionId: windowState.sessionId,
            }
          : 'NOT FOUND'
      );

      if (windowState && !windowState.window.isDestroyed()) {
        // Wait for window to actually close (this ensures beforeunload + flushSync complete)
        closePromises.push(waitForClose(windowState.window));
        closedInfo.push({ sessionId: windowState.sessionId, agentId: windowState.agentId });
      }
      state.windows.delete(windowState?.windowKey ?? sessionIdOrKey);
      if (state.focusedWindowKey === (windowState?.windowKey ?? sessionIdOrKey)) {
        state.focusedWindowKey = null;
      }
    } else {
      // Close all windows
      for (const [_key, ws] of state.windows) {
        if (!ws.window.isDestroyed()) {
          closePromises.push(waitForClose(ws.window));
        }
        closedInfo.push({ sessionId: ws.sessionId, agentId: ws.agentId });
      }
      state.windows.clear();
      state.focusedWindowKey = null;
    }

    // Wait for all windows to fully close (ensures beforeunload handlers complete)
    if (closePromises.length > 0) {
      await Promise.all(closePromises);
    }

    // Notify main window that overlays were closed (so it can restore dialog)
    // Skip if skipRestore is true (X button closes without restoring main dialog)
    if (!options.skipRestore && !mainWindow.isDestroyed() && closedInfo.length > 0) {
      for (const info of closedInfo) {
        mainWindow.webContents.send('session-overlay:closed', {
          sessionId: info.sessionId,
          agentId: info.agentId,
        });
      }
    }

    return { success: true };
  } catch (error) {
    console.error('[SessionOverlay] Failed to disable avatar overlay:', error);
    return { success: false };
  }
}

export async function disableSessionOverlayByAgentId(
  mainWindow: BrowserWindow,
  agentId: string,
  options: { skipRestore?: boolean } = {}
): Promise<{ success: boolean; closedCount: number }> {
  if (!agentId.trim()) {
    return { success: false, closedCount: 0 };
  }

  const targets = Array.from(state.windows.values())
    .filter(ws => ws.agentId === agentId)
    .map(ws => ws.windowKey);

  let closedCount = 0;
  for (const key of targets) {
    const result = await disableSessionOverlay(mainWindow, key, options);
    if (result.success) {
      closedCount += 1;
    }
  }

  return { success: true, closedCount };
}

export async function pruneInactiveSessionOverlays(
  mainWindow: BrowserWindow,
  activeSessionIds: string[]
): Promise<{ success: boolean; closedCount: number }> {
  const activeSet = new Set(
    activeSessionIds.map(id => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
  );

  const staleKeys = Array.from(state.windows.values())
    .filter(ws => {
      const sid = typeof ws.sessionId === 'string' ? ws.sessionId.trim() : '';
      return Boolean(sid) && !activeSet.has(sid);
    })
    .map(ws => ws.windowKey);

  let closedCount = 0;
  for (const key of staleKeys) {
    const result = await disableSessionOverlay(mainWindow, key, { skipRestore: true });
    if (result.success) {
      closedCount += 1;
    }
  }

  if (closedCount > 0) {
    sweepOrphanOverlayWindows();
  }

  return { success: true, closedCount };
}

/**
 * Find window state by sessionId or windowKey
 * NOTE: Does NOT lookup by agentId to avoid closing wrong windows on ChatDialog remount
 */
function findWindowState(sessionIdOrKey: string): AvatarWindowState | undefined {
  // Try direct key lookup first
  const windowState = state.windows.get(sessionIdOrKey);
  if (windowState) return windowState;

  // Try to find by sessionId in window state
  for (const [_key, ws] of state.windows) {
    if (ws.sessionId === sessionIdOrKey) {
      return ws;
    }
  }

  return undefined;
}

/**
 * Find window state by agentId (first match)
 */
function findWindowStateByAgent(agentId: string): AvatarWindowState | undefined {
  for (const [_key, ws] of state.windows) {
    if (ws.agentId === agentId && !ws.window.isDestroyed()) {
      return ws;
    }
  }
  return undefined;
}

/**
 * Resize an overlay window (for dialog panel expansion)
 * Pass -1 for width or height to keep current value
 */
export function resizeOverlayWindow(
  sessionIdOrKey: string,
  width: number,
  height: number
): { success: boolean } {
  const windowState = findWindowState(sessionIdOrKey);
  if (!windowState || windowState.window.isDestroyed()) {
    return { success: false };
  }

  const win = windowState.window;
  const [currentX, currentY] = win.getPosition();
  const currentBounds = win.getBounds();

  // Use current values if -1 is passed
  const newWidth = width === -1 ? currentBounds.width : width;
  const newHeight = height === -1 ? currentBounds.height : height;

  // When expanding width, shift window left to keep right edge in place
  const widthDelta = newWidth - currentBounds.width;
  const newX = currentX - widthDelta;

  win.setBounds({
    x: newX,
    y: currentY,
    width: newWidth,
    height: newHeight,
  });

  windowState.size = { width: newWidth, height: newHeight };
  windowState.position.x = newX;

  return { success: true };
}

/**
 * Get HTML path for stream dock
 */
function getStreamDockHtmlPath(): string {
  const isDev = !app.isPackaged;
  if (isDev) {
    return path.join(__dirname, '..', 'stream-dock.html');
  }
  return path.join(__dirname, '..', 'stream-dock.html');
}

/**
 * Create or show the stream dock window for an overlay
 * Positions itself vertically on the left of the main overlay window
 */
export function showStreamDock(
  sessionIdOrKey: string,
  streams: Array<{ streamId: string; type: string; title?: string }>,
  streamData?: Record<string, unknown>
): { success: boolean } {
  const windowState = findWindowState(sessionIdOrKey);
  if (!windowState || windowState.window.isDestroyed()) {
    console.log('[SessionOverlay] showStreamDock: main window not found');
    return { success: false };
  }

  windowState.streamDockPayload = { streams, streamData };

  const mainWindow = windowState.window;
  const [mainX, mainY] = mainWindow.getPosition();
  const mainBounds = mainWindow.getBounds();

  // Calculate position to the LEFT of the main window (vertical stack)
  const dockX = mainX - STREAM_DOCK_WIDTH - STREAM_DOCK_GAP;
  const dockHeight = mainBounds.height;

  // If stream dock already exists, update it
  if (windowState.streamDockWindow && !windowState.streamDockWindow.isDestroyed()) {
    windowState.streamDockWindow.setBounds({
      x: dockX,
      y: mainY,
      width: STREAM_DOCK_WIDTH,
      height: dockHeight,
    });
    windowState.streamDockWindow.webContents.send('stream-dock:update', { streams, streamData });
    // Use showInactive() to prevent stealing focus from other windows
    windowState.streamDockWindow.showInactive();
    console.log('[SessionOverlay] Updated stream dock:', { streams: streams.length });
    return { success: true };
  }

  // Create new stream dock window as child of main window
  // Child windows automatically follow parent's z-order
  const streamDock = new BrowserWindow({
    parent: mainWindow,
    width: STREAM_DOCK_WIDTH,
    height: dockHeight,
    x: dockX,
    y: mainY,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: isStickyChatWindowEnabled(windowState),
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    focusable: true, // Enable focus for drag support (header uses -webkit-app-region: drag)
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  });

  applyAlwaysOnTop(streamDock, isStickyChatWindowEnabled(windowState));
  attachOverlayDiagnostics(streamDock, 'stream-dock');

  // Enable click-through by default - renderer will toggle based on mouse position
  streamDock.setIgnoreMouseEvents(true, { forward: true });

  // Flag to prevent circular updates during synchronized dragging
  let isDraggingFromDock = false;

  // Track main window movement to keep dock aligned (LEFT of main window)
  const mainMoveHandler = () => {
    if (streamDock.isDestroyed() || isDraggingFromDock) return;
    const [newX, newY] = mainWindow.getPosition();
    const newBounds = mainWindow.getBounds();
    streamDock.setBounds({
      x: newX - STREAM_DOCK_WIDTH - STREAM_DOCK_GAP,
      y: newY,
      width: STREAM_DOCK_WIDTH,
      height: newBounds.height,
    });
  };

  // Track stream dock movement to keep main window aligned (when dragging from dock)
  const dockMoveHandler = () => {
    if (mainWindow.isDestroyed()) return;
    isDraggingFromDock = true;
    const [dockX, dockY] = streamDock.getPosition();
    const mainBounds = mainWindow.getBounds();
    // Move main window to the RIGHT of where dock is now
    mainWindow.setPosition(dockX + STREAM_DOCK_WIDTH + STREAM_DOCK_GAP, dockY);
    // Reset flag after a short delay to allow the main's move handler to run
    setTimeout(() => {
      isDraggingFromDock = false;
    }, 50);
  };

  mainWindow.on('moved', mainMoveHandler);
  mainWindow.on('resize', mainMoveHandler);
  streamDock.on('moved', dockMoveHandler);

  // Clean up when dock or main window closes
  streamDock.on('closed', () => {
    mainWindow.removeListener('moved', mainMoveHandler);
    mainWindow.removeListener('resize', mainMoveHandler);
    if (windowState) {
      windowState.streamDockWindow = null;
    }
    console.log('[SessionOverlay] Stream dock closed');
  });

  mainWindow.on('closed', () => {
    if (!streamDock.isDestroyed()) {
      streamDock.close();
    }
  });

  // Load the stream dock HTML
  const isDev = !app.isPackaged;
  if (isDev) {
    const devServerUrl =
      process.env.VITE_DEV_SERVER_URL ||
      `http://localhost:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`;
    void streamDock.loadURL(`${devServerUrl}/stream-dock.html`);
  } else {
    // In production, load from Express server (HTML files are in dist/, not electron/)
    const serverPort = parseInt(process.env.SERVER_PORT || '49117');
    void streamDock.loadURL(`http://localhost:${serverPort}/stream-dock.html`);
  }

  // Send initial streams once loaded
  streamDock.webContents.on('did-finish-load', () => {
    streamDock.webContents.send('stream-dock:init', {
      sessionId: windowState.sessionId,
      agentId: windowState.agentId,
      streams,
      streamData,
    });
  });

  windowState.streamDockWindow = streamDock;
  console.log('[SessionOverlay] Created stream dock:', {
    streams: streams.length,
    x: dockX,
    y: mainY,
  });

  return { success: true };
}

/**
 * Hide the stream dock window for an overlay
 */
export function hideStreamDock(sessionIdOrKey: string): { success: boolean } {
  const windowState = findWindowState(sessionIdOrKey);
  if (!windowState) {
    return { success: true };
  }

  if (windowState.streamDockWindow && !windowState.streamDockWindow.isDestroyed()) {
    windowState.streamDockWindow.hide();
    console.log('[SessionOverlay] Hidden stream dock');
  }
  windowState.streamDockPayload = null;

  return { success: true };
}

/**
 * Close the stream dock window for an overlay
 */
export function closeStreamDock(sessionIdOrKey: string): { success: boolean } {
  const windowState = findWindowState(sessionIdOrKey);
  if (!windowState) {
    return { success: true };
  }

  if (windowState.streamDockWindow && !windowState.streamDockWindow.isDestroyed()) {
    windowState.streamDockWindow.close();
    windowState.streamDockWindow = null;
    console.log('[SessionOverlay] Closed stream dock');
  }
  windowState.streamDockPayload = null;

  return { success: true };
}

/**
 * Get HTML path for dialog panel
 */
function getDialogPanelHtmlPath(): string {
  const isDev = !app.isPackaged;
  if (isDev) {
    return path.join(__dirname, '..', 'dialog-overlay.html');
  }
  return path.join(__dirname, '..', 'dialog-overlay.html');
}

/**
 * Show the dialog panel for an overlay window
 * Positions itself on the LEFT side of the main overlay window
 */
export function showDialogOverlay(
  sourceWindowKey: string,
  dialogType: string,
  dialogProps?: Record<string, unknown>
): { success: boolean } {
  const windowState = findWindowState(sourceWindowKey);
  if (!windowState || windowState.window.isDestroyed()) {
    console.log('[SessionOverlay] showDialogOverlay: main window not found');
    return { success: false };
  }

  const mainWindow = windowState.window;
  const [mainX, mainY] = mainWindow.getPosition();
  const mainBounds = mainWindow.getBounds();

  // Calculate position to the LEFT of stream dock (if exists) or LEFT of main window
  // Layout: [Dialog Panel] [Stream Dock] [Main Window]
  const hasStreamDock = windowState.streamDockWindow && !windowState.streamDockWindow.isDestroyed();
  const leftEdge = hasStreamDock
    ? mainX - STREAM_DOCK_WIDTH - STREAM_DOCK_GAP // Left of stream dock
    : mainX; // Left of main window
  const panelX = leftEdge - DIALOG_PANEL_WIDTH - DIALOG_PANEL_GAP;
  const panelHeight = mainBounds.height;

  // If dialog panel already exists, update it
  if (windowState.dialogPanelWindow && !windowState.dialogPanelWindow.isDestroyed()) {
    windowState.dialogPanelWindow.setBounds({
      x: panelX,
      y: mainY,
      width: DIALOG_PANEL_WIDTH,
      height: panelHeight,
    });
    windowState.dialogPanelWindow.webContents.send('dialog-overlay:show', {
      sourceWindowKey,
      dialogType,
      dialogProps,
    });
    // Use showInactive() to prevent stealing focus from other windows
    windowState.dialogPanelWindow.showInactive();
    // Make interactive now that content is visible
    windowState.dialogPanelWindow.setIgnoreMouseEvents(false);
    console.log(`[SessionOverlay] Updated dialog panel: ${dialogType}`);
    return { success: true };
  }

  // Create new dialog panel window
  const dialogPanel = new BrowserWindow({
    width: DIALOG_PANEL_WIDTH,
    height: panelHeight,
    x: panelX,
    y: mainY,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: isStickyChatWindowEnabled(windowState),
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
    },
  });

  applyAlwaysOnTop(dialogPanel, isStickyChatWindowEnabled(windowState));
  attachOverlayDiagnostics(dialogPanel, 'dialog-panel');

  // Enable click-through by default - renderer will toggle based on content visibility
  dialogPanel.setIgnoreMouseEvents(true, { forward: true });

  // Flag to prevent circular updates during synchronized dragging
  let isDraggingFromPanel = false;

  // Track main window movement to keep panel aligned
  // Layout: [Dialog Panel] [Stream Dock] [Main Window]
  const mainMoveHandler = () => {
    if (dialogPanel.isDestroyed() || isDraggingFromPanel) return;
    const [newX, newY] = mainWindow.getPosition();
    const newBounds = mainWindow.getBounds();
    // Position to left of stream dock (if exists) or left of main window
    const dockActive = windowState.streamDockWindow && !windowState.streamDockWindow.isDestroyed();
    const leftEdge = dockActive ? newX - STREAM_DOCK_WIDTH - STREAM_DOCK_GAP : newX;
    dialogPanel.setBounds({
      x: leftEdge - DIALOG_PANEL_WIDTH - DIALOG_PANEL_GAP,
      y: newY,
      width: DIALOG_PANEL_WIDTH,
      height: newBounds.height,
    });
  };

  // Track dialog panel movement to keep main window aligned (when dragging from panel)
  const panelMoveHandler = () => {
    if (mainWindow.isDestroyed()) return;
    isDraggingFromPanel = true;
    const [panelX, panelY] = dialogPanel.getPosition();
    // Calculate where main window should be based on panel position
    // Layout: [Dialog Panel] [Stream Dock?] [Main Window]
    const dockActive = windowState.streamDockWindow && !windowState.streamDockWindow.isDestroyed();
    const mainX = dockActive
      ? panelX + DIALOG_PANEL_WIDTH + DIALOG_PANEL_GAP + STREAM_DOCK_WIDTH + STREAM_DOCK_GAP
      : panelX + DIALOG_PANEL_WIDTH + DIALOG_PANEL_GAP;
    mainWindow.setPosition(mainX, panelY);
    // Reset flag after a short delay
    setTimeout(() => {
      isDraggingFromPanel = false;
    }, 50);
  };

  mainWindow.on('moved', mainMoveHandler);
  mainWindow.on('resize', mainMoveHandler);
  dialogPanel.on('moved', panelMoveHandler);

  // Clean up when panel or main window closes
  dialogPanel.on('closed', () => {
    mainWindow.removeListener('moved', mainMoveHandler);
    mainWindow.removeListener('resize', mainMoveHandler);
    if (windowState) {
      windowState.dialogPanelWindow = null;
    }
    console.log('[SessionOverlay] Dialog panel closed');
  });

  mainWindow.on('closed', () => {
    if (!dialogPanel.isDestroyed()) {
      dialogPanel.close();
    }
  });

  // Load the dialog panel HTML
  const isDev = !app.isPackaged;
  if (isDev) {
    const devServerUrl =
      process.env.VITE_DEV_SERVER_URL ||
      `http://localhost:${process.env.VITE_DESKTOP_APP_PORT || '5174'}`;
    void dialogPanel.loadURL(`${devServerUrl}/dialog-overlay.html`);
  } else {
    // In production, load from Express server (HTML files are in dist/, not electron/)
    const serverPort = parseInt(process.env.SERVER_PORT || '49117');
    void dialogPanel.loadURL(`http://localhost:${serverPort}/dialog-overlay.html`);
  }

  // Send dialog info once loaded
  dialogPanel.webContents.on('did-finish-load', () => {
    dialogPanel.webContents.send('dialog-overlay:show', {
      sourceWindowKey,
      dialogType,
      dialogProps,
    });
    // Make interactive now that content is visible
    if (!dialogPanel.isDestroyed()) {
      dialogPanel.setIgnoreMouseEvents(false);
    }
  });

  windowState.dialogPanelWindow = dialogPanel;
  console.log(`[SessionOverlay] Created dialog panel: ${dialogType} at x=${panelX}`);

  return { success: true };
}

/**
 * Hide the dialog panel for an overlay window
 */
export function hideDialogOverlay(sessionIdOrKey?: string): { success: boolean } {
  // If key provided, hide that specific panel
  if (sessionIdOrKey) {
    const windowState = findWindowState(sessionIdOrKey);
    if (windowState?.dialogPanelWindow && !windowState.dialogPanelWindow.isDestroyed()) {
      // Restore click-through before hiding so the window doesn't block events
      // if it's re-shown without content
      windowState.dialogPanelWindow.setIgnoreMouseEvents(true, { forward: true });
      windowState.dialogPanelWindow.hide();
      windowState.dialogPanelWindow.webContents.send('dialog-overlay:hide');
      console.log('[SessionOverlay] Hidden dialog panel');
    }
    return { success: true };
  }

  // Otherwise hide all dialog panels
  for (const [_key, ws] of state.windows) {
    if (ws.dialogPanelWindow && !ws.dialogPanelWindow.isDestroyed()) {
      ws.dialogPanelWindow.setIgnoreMouseEvents(true, { forward: true });
      ws.dialogPanelWindow.hide();
      ws.dialogPanelWindow.webContents.send('dialog-overlay:hide');
    }
  }
  console.log('[SessionOverlay] Hidden all dialog panels');
  return { success: true };
}

/**
 * Close the dialog panel for an overlay window
 */
export function closeDialogPanel(sessionIdOrKey: string): { success: boolean } {
  const windowState = findWindowState(sessionIdOrKey);
  if (!windowState) {
    return { success: true };
  }

  if (windowState.dialogPanelWindow && !windowState.dialogPanelWindow.isDestroyed()) {
    windowState.dialogPanelWindow.close();
    windowState.dialogPanelWindow = null;
    console.log('[SessionOverlay] Closed dialog panel');
  }

  return { success: true };
}

/**
 * Queue an event for later delivery when window becomes available.
 * Critical events (tool lifecycle + stop) are queued to prevent loss
 * during window recreation.
 */
function queueEventForSession(sessionIdOrKey: string, eventType: string, payload: unknown): void {
  // Only queue critical lifecycle events that drive overlay UI state.
  const criticalEvents = ['tool_start', 'tool_complete', 'tool_error'];
  if (!criticalEvents.includes(eventType)) {
    return;
  }

  let queue = state.eventQueue.get(sessionIdOrKey);
  if (!queue) {
    queue = [];
    state.eventQueue.set(sessionIdOrKey, queue);
  }

  queue.push({
    eventType,
    payload,
    timestamp: Date.now(),
  });

  console.log(
    `[SessionOverlay] Queued ${eventType} for ${sessionIdOrKey} (queue size: ${queue.length})`
  );
}

/**
 * Flush queued events to the window, removing expired events.
 */
function flushQueuedEventsToWindow(windowKey: string, windowState: AvatarWindowState): void {
  // Try both windowKey and sessionId as queue keys
  const keysToCheck = [windowKey];
  if (windowState.sessionId && windowState.sessionId !== windowKey) {
    keysToCheck.push(windowState.sessionId);
  }

  const now = Date.now();

  for (const key of keysToCheck) {
    const queue = state.eventQueue.get(key);
    if (!queue || queue.length === 0) continue;

    // Filter expired events and deliver valid ones
    const validEvents = queue.filter(e => now - e.timestamp < EVENT_QUEUE_TTL_MS);
    const expiredCount = queue.length - validEvents.length;

    if (expiredCount > 0) {
      console.log(`[SessionOverlay] Discarded ${expiredCount} expired events for ${key}`);
    }

    if (validEvents.length > 0) {
      console.log(`[SessionOverlay] Flushing ${validEvents.length} queued events to ${windowKey}`);
      for (const event of validEvents) {
        const sent = safeSendOverlayEvent(windowState, event.eventType, event.payload, key);
        if (!sent) {
          break;
        }
      }
    }

    // Clear the queue
    state.eventQueue.delete(key);
  }
}

const isOverlayWindowUsable = (window: BrowserWindow | null | undefined): boolean => {
  if (!window || window.isDestroyed()) {
    return false;
  }
  const webContents = window.webContents;
  if (!webContents || webContents.isDestroyed?.()) {
    return false;
  }
  const isCrashed =
    typeof (webContents as any).isCrashed === 'function' && (webContents as any).isCrashed();
  return !isCrashed;
};

const safeSendOverlayEvent = (
  windowState: AvatarWindowState,
  eventType: string,
  payload: unknown,
  queueKey: string
): boolean => {
  if (!isOverlayWindowUsable(windowState.window)) {
    queueEventForSession(queueKey, eventType, payload);
    return false;
  }
  try {
    windowState.window.webContents.send('session-overlay:session-event', {
      type: eventType,
      payload,
      sessionId: windowState.sessionId,
      agentId: windowState.agentId,
    });
    return true;
  } catch (error) {
    console.error('[SessionOverlay] Failed to forward event to overlay:', error);
    queueEventForSession(queueKey, eventType, payload);
    if (!windowState.window.isDestroyed()) {
      state.windows.delete(windowState.windowKey);
      try {
        windowState.window.destroy();
      } catch {
        // Ignore destroy failures - window may already be torn down.
      }
    }
    return false;
  }
};

/**
 * Forward a session event to the appropriate overlay window
 */
export function forwardSessionEventToOverlay(
  sessionIdOrKey: string,
  eventType: string,
  payload: unknown
): void {
  const windowState = findWindowState(sessionIdOrKey);
  if (!windowState || !isOverlayWindowUsable(windowState.window)) {
    // Queue critical events for when window is recreated
    queueEventForSession(sessionIdOrKey, eventType, payload);
    return;
  }

  safeSendOverlayEvent(windowState, eventType, payload, sessionIdOrKey);
}

/**
 * Forward a session event to overlay by agentId (for pending windows)
 */
export function forwardSessionEventByAgentId(
  agentId: string,
  eventType: string,
  payload: unknown
): void {
  cleanupDestroyedOverlayState();

  // Try pending window first (sessionId not assigned yet).
  let windowState: AvatarWindowState | undefined;
  for (const ws of state.windows.values()) {
    if (ws.agentId === agentId && !ws.sessionId) {
      windowState = ws;
      break;
    }
  }

  // If not found, search by agentId
  if (!windowState) {
    for (const [_key, ws] of state.windows) {
      if (ws.agentId === agentId) {
        windowState = ws;
        break;
      }
    }
  }

  if (!windowState || !isOverlayWindowUsable(windowState.window)) {
    // Queue critical events for when window is recreated
    queueEventForSession(agentId, eventType, payload);
    return;
  }

  safeSendOverlayEvent(windowState, eventType, payload, agentId);
}

/**
 * Get state for a specific overlay or all overlays
 */
export function getSessionOverlayState(sessionIdOrKey?: string): {
  isActive: boolean;
  agentId: string | null;
  sessionId: string | null;
  mode?: 'text' | 'voice';
  position: { x: number; y: number };
  isFocused: boolean;
  windowCount: number;
  sessionContext?: string | null;
  summonMessage?: string;
  skipIntroPhrase?: boolean;
  hideLiveStreams?: boolean;
  wakeWordDetected?: boolean;
} {
  if (sessionIdOrKey) {
    const windowState = findWindowState(sessionIdOrKey);
    if (windowState) {
      return {
        isActive: true,
        agentId: windowState.agentId,
        sessionId: windowState.sessionId,
        mode: windowState.mode,
        position: windowState.position,
        isFocused: state.focusedWindowKey === windowState.windowKey,
        windowCount: state.windows.size,
        sessionContext: windowState.sessionContext ?? null,
        summonMessage: windowState.summonMessage,
        skipIntroPhrase: windowState.skipIntroPhrase,
        hideLiveStreams: windowState.hideLiveStreams,
        wakeWordDetected: windowState.wakeWordDetected,
      };
    }
  }

  // Return general state - find focused window's info
  let focusedAgentId: string | null = null;
  let focusedSessionId: string | null = null;
  let focusedMode: 'text' | 'voice' | undefined;
  let focusedSessionContext: string | null | undefined;
  let focusedSummonMessage: string | undefined;
  let focusedSkipIntroPhrase: boolean | undefined;
  let focusedHideLiveStreams: boolean | undefined;
  let focusedWakeWordDetected: boolean | undefined;
  if (state.focusedWindowKey) {
    const focused = state.windows.get(state.focusedWindowKey);
    if (focused) {
      focusedAgentId = focused.agentId;
      focusedSessionId = focused.sessionId;
      focusedMode = focused.mode;
      focusedSessionContext = focused.sessionContext ?? null;
      focusedSummonMessage = focused.summonMessage;
      focusedSkipIntroPhrase = focused.skipIntroPhrase;
      focusedHideLiveStreams = focused.hideLiveStreams;
      focusedWakeWordDetected = focused.wakeWordDetected;
    }
  }

  return {
    isActive: state.windows.size > 0,
    agentId: focusedAgentId,
    sessionId: focusedSessionId,
    mode: focusedMode,
    position: { x: -1, y: -1 },
    isFocused: false,
    windowCount: state.windows.size,
    sessionContext: focusedSessionContext,
    summonMessage: focusedSummonMessage,
    skipIntroPhrase: focusedSkipIntroPhrase,
    hideLiveStreams: focusedHideLiveStreams,
    wakeWordDetected: focusedWakeWordDetected,
  };
}

/**
 * Get overlay state for a specific agent (first matching window).
 */
export function getAgentOverlayState(agentId: string): {
  isActive: boolean;
  agentId: string | null;
  sessionId: string | null;
  mode?: 'text' | 'voice';
  position: { x: number; y: number };
  isFocused: boolean;
  windowCount: number;
} {
  const windowState = findWindowStateByAgent(agentId);
  if (windowState) {
    return {
      isActive: true,
      agentId: windowState.agentId,
      sessionId: windowState.sessionId,
      mode: windowState.mode,
      position: windowState.position,
      isFocused: state.focusedWindowKey === windowState.windowKey,
      windowCount: state.windows.size,
    };
  }

  return {
    isActive: false,
    agentId: null,
    sessionId: null,
    mode: undefined,
    position: { x: -1, y: -1 },
    isFocused: false,
    windowCount: state.windows.size,
  };
}

/**
 * Check if a session's overlay window is focused (for mic routing)
 */
export function isOverlayFocused(sessionIdOrKey: string): boolean {
  const windowState = findWindowState(sessionIdOrKey);
  return windowState ? state.focusedWindowKey === windowState.windowKey : false;
}

/**
 * Get the currently focused session ID (may be null if pending)
 */
export function getFocusedSessionId(): string | null {
  if (!state.focusedWindowKey) return null;
  const focused = state.windows.get(state.focusedWindowKey);
  return focused?.sessionId ?? null;
}

/**
 * Get the currently focused agent ID
 */
export function getFocusedAgentId(): string | null {
  if (!state.focusedWindowKey) return null;
  const focused = state.windows.get(state.focusedWindowKey);
  return focused?.agentId ?? null;
}

/**
 * Get the currently focused window key
 */
export function getFocusedWindowKey(): string | null {
  return state.focusedWindowKey;
}

/**
 * Helper to find sender window state
 * Checks both main overlay windows and companion windows (stream dock, dialog panel)
 */
function findSenderWindowState(sender: Electron.WebContents): AvatarWindowState | null {
  const senderId = sender.id;

  // Check preloaded windows first - they intentionally have no session mapping yet.
  for (const preloadWindow of state.preloadedWindows) {
    if (!preloadWindow.isDestroyed() && preloadWindow.webContents === sender) {
      return {
        window: preloadWindow,
        agentId: '',
        sessionId: null,
        windowKey: 'preloaded',
        position: { x: 0, y: 0 },
        size: { width: 0, height: 0 },
        mode: 'voice',
      };
    }
  }

  // First check registered session windows
  for (const [_key, ws] of state.windows) {
    // Check main window
    if (!ws.window.isDestroyed() && ws.window.webContents === sender) {
      return ws;
    }
    // Check stream dock companion window
    if (
      ws.streamDockWindow &&
      !ws.streamDockWindow.isDestroyed() &&
      ws.streamDockWindow.webContents === sender
    ) {
      return ws;
    }
    // Check dialog panel companion window
    if (
      ws.dialogPanelWindow &&
      !ws.dialogPanelWindow.isDestroyed() &&
      ws.dialogPanelWindow.webContents === sender
    ) {
      return ws;
    }
  }

  return null;
}

/**
 * Setup IPC handlers for avatar overlay
 */
export function setupSessionOverlayHandlers(mainWindow: BrowserWindow): void {
  const sweepResult = sweepOrphanOverlayWindows();
  if (sweepResult.closedOrphans > 0 || sweepResult.removedStateEntries > 0) {
    console.log(
      `[SessionOverlay] Swept startup overlays: closedOrphans=${sweepResult.closedOrphans}, removedStateEntries=${sweepResult.removedStateEntries}`
    );
  }

  // Clean up any existing preloaded windows (prevents duplicates on HMR reload)
  if (state.preloadedWindows.length > 0) {
    console.log(
      `[SessionOverlay] Cleaning up ${state.preloadedWindows.length} preloaded windows (HMR reload)`
    );
    state.preloadedWindows.forEach(w => {
      if (!w.isDestroyed()) {
        w.close();
      }
    });
    state.preloadedWindows = [];
  }

  // Remove existing handlers to prevent duplicates on HMR
  const handlersToRemove = [
    'avatar-mode:enable',
    'avatar-mode:update-session',
    'avatar-mode:update-mode',
    'avatar-mode:send-agent-info',
    'avatar-mode:disable',
    'avatar-mode:get-state',
    'avatar-mode:get-agent-state',
    'avatar-mode:send-audio-data',
    'avatar-mode:set-tts-state',
    'avatar-mode:preload',
    'dialog-overlay:show',
    'dialog-overlay:hide',
    'session-overlay:update-streams',
    'session-overlay:get-focused-agent',
    'session-overlay:open-stream-in-main',
    'session-overlay:resize',
    'stream-dock:show',
    'stream-dock:hide',
    'stream-dock:close',
    'stream-dock:set-ignore-mouse',
    'session-overlay:set-ignore-mouse',
    'session-overlay:get-sticky-chat-window',
    'session-overlay:set-sticky-chat-window',
    'dialog-panel:set-ignore-mouse',
    'session-overlay:is-focused',
    'session-overlay:toggle-fullscreen',
    'session-overlay:begin-drag',
    'session-overlay:update-drag',
    'session-overlay:end-drag',
  ];
  handlersToRemove.forEach(channel => ipcMain.removeHandler(channel));

  // Remove existing listeners
  const listenersToRemove = [
    'session-overlay:exit',
    'session-overlay:minimize',
    'session-overlay:start-voice',
    'session-overlay:stop-voice',
    'session-overlay:approve-tool',
    'session-overlay:reject-tool',
    'avatar-mode:forward-event',
  ];
  listenersToRemove.forEach(channel => ipcMain.removeAllListeners(channel));

  // Enable avatar overlay mode (sessionId is now optional)
  ipcMain.handle(
    'avatar-mode:enable',
    async (
      _event,
      {
        agentId,
        sessionId,
        mode,
        agentName,
        introductionPhrases,
        examplePhrases,
        sessionContext,
        skipMinimize,
        skipIntroPhrase,
        hideLiveStreams,
        summonMessage,
        wakeWordDetected,
        agentConfig,
      }: {
        agentId: string;
        sessionId?: string | null;
        mode?: 'text' | 'voice';
        agentName?: string;
        introductionPhrases?: string[];
        examplePhrases?: string[];
        sessionContext?: string | null;
        skipMinimize?: boolean;
        skipIntroPhrase?: boolean;
        hideLiveStreams?: boolean;
        summonMessage?: string;
        wakeWordDetected?: boolean;
        agentConfig?: AgentConfig;
      }
    ) => {
      try {
        // Pass all initial data to enableSessionOverlay - it will be included in init event
        const result = await enableSessionOverlay(
          mainWindow,
          agentId,
          sessionId ?? null,
          mode ?? 'voice',
          agentName,
          introductionPhrases,
          examplePhrases,
          skipIntroPhrase,
          hideLiveStreams,
          summonMessage,
          wakeWordDetected,
          agentConfig,
          sessionContext
        );

        // Minimize the main window when the overlay is successfully enabled
        // Skip minimizing when opening existing sessions from sidebar (skipMinimize=true)
        if (result.success && mainWindow && !mainWindow.isDestroyed() && !skipMinimize) {
          mainWindow.minimize();
        }

        return result;
      } catch (error) {
        console.error('[SessionOverlay] IPC avatar-mode:enable error:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          windowKey: '',
        };
      }
    }
  );

  // Update session ID for a pending overlay window
  ipcMain.handle(
    'avatar-mode:update-session',
    (_event, { agentId, sessionId }: { agentId: string; sessionId: string }) => {
      try {
        if (sessionId === agentId) {
          console.warn('[SessionOverlay] Ignoring update-session with agentId as sessionId');
          return { success: false };
        }

        const senderState = findSenderWindowState(_event.sender);
        if (senderState && !senderState.sessionId && !senderState.window.isDestroyed()) {
          const pendingKey = senderState.windowKey;
          const newKey = generateWindowKey(agentId, sessionId);

          senderState.sessionId = sessionId;
          senderState.windowKey = newKey;

          state.windows.delete(pendingKey);
          state.windows.set(newKey, senderState);

          if (state.focusedWindowKey === pendingKey) {
            state.focusedWindowKey = newKey;
          }

          senderState.window.webContents.send('session-overlay:session-updated', { sessionId });

          console.log(`[SessionOverlay] Session updated (sender): ${pendingKey} -> ${newKey}`);
          return { success: true };
        }

        return updateOverlaySession(agentId, sessionId);
      } catch (error) {
        console.error('[SessionOverlay] IPC avatar-mode:update-session error:', error);
        return { success: false };
      }
    }
  );

  // Update mode (voice/text) for an overlay window
  ipcMain.handle(
    'avatar-mode:update-mode',
    (_event, { sessionId, mode }: { sessionId: string; mode: OverlayMode }) => {
      try {
        const result = updateOverlayMode(sessionId, mode);
        if (result.success && !mainWindow.isDestroyed()) {
          // Notify main window of state change so WakeWordSummonListener can update
          const overallState = getSessionOverlayState();
          mainWindow.webContents.send('avatar-mode:state-changed', {
            isActive: overallState.isActive,
            agentId: overallState.agentId,
            sessionId: overallState.sessionId,
            mode: overallState.mode,
          });
        }
        return result;
      } catch (error) {
        console.error('[SessionOverlay] IPC avatar-mode:update-mode error:', error);
        return { success: false };
      }
    }
  );

  // Send agent info to overlay window
  ipcMain.handle(
    'avatar-mode:send-agent-info',
    (
      _event,
      {
        agentId,
        name,
        introductionPhrases,
        examplePhrases,
        fillerPhrases,
        agentConfig,
      }: {
        agentId: string;
        name: string;
        introductionPhrases?: string[];
        examplePhrases?: string[];
        fillerPhrases?: string[];
        agentConfig?: AgentConfig;
      }
    ) => {
      try {
        // Find overlay window for this agent
        const windowState = findWindowStateByAgent(agentId);
        if (!windowState || windowState.window.isDestroyed()) {
          return { success: false };
        }

        // Send agent info event to the overlay
        windowState.window.webContents.send('session-overlay:session-event', {
          type: 'agent_info',
          payload: { name, introductionPhrases, examplePhrases, fillerPhrases, agentConfig },
        });

        console.log('[SessionOverlay] Sent agent info:', { agentId, name });
        return { success: true };
      } catch (error) {
        console.error('[SessionOverlay] IPC avatar-mode:send-agent-info error:', error);
        return { success: false };
      }
    }
  );

  // Disable avatar overlay mode (specific session/key or all)
  ipcMain.handle('avatar-mode:disable', async (_event, sessionIdOrKey?: string) => {
    try {
      const result = await disableSessionOverlay(mainWindow, sessionIdOrKey);
      sweepOrphanOverlayWindows();
      return result;
    } catch (error) {
      console.error('[SessionOverlay] IPC avatar-mode:disable error:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  // Get avatar overlay state - identify calling window if no sessionId provided
  ipcMain.handle('avatar-mode:get-state', (_event, sessionIdOrKey?: string) => {
    try {
      // If no sessionIdOrKey, try to find the window that called this
      if (!sessionIdOrKey) {
        const sender = findSenderWindowState(_event.sender);
        if (sender) {
          // If caller is a preloaded pool window (not yet assigned to an agent/session),
          // return an uninitialized state to prevent it from rendering ChatDialog
          // with another window's state.
          //
          // IMPORTANT: A real overlay window may legitimately have sessionId=null while
          // waiting for lazy session creation. Those windows still need agent/mode state
          // from get-state as a fallback if the init event was missed.
          if (sender.windowKey === 'preloaded') {
            return buildUninitializedOverlayState();
          }
          sessionIdOrKey = sender.windowKey;
        } else {
          const senderUrl = _event.sender.getURL();
          const isOverlayCaller = isAllowedOverlayRoute(senderUrl, 'session-overlay.html');
          if (isOverlayCaller) {
            return buildUninitializedOverlayState();
          }
        }
      }
      return getSessionOverlayState(sessionIdOrKey);
    } catch (error) {
      console.error('[SessionOverlay] IPC avatar-mode:get-state error:', error);
      return { enabled: false };
    }
  });

  // Get overlay state for a specific agent
  ipcMain.handle('avatar-mode:get-agent-state', (_event, { agentId }: { agentId: string }) => {
    try {
      if (typeof agentId !== 'string' || !agentId.trim()) {
        return { isActive: false };
      }
      return getAgentOverlayState(agentId.trim());
    } catch (error) {
      console.error('[SessionOverlay] IPC avatar-mode:get-agent-state error:', error);
      return { isActive: false };
    }
  });

  // Resize overlay window (accepts sessionId, windowKey, or finds from sender)
  ipcMain.handle(
    'session-overlay:resize',
    (
      _event,
      { sessionId, width, height }: { sessionId?: string; width: number; height: number }
    ) => {
      try {
        // If no sessionId, find from sender
        let key = sessionId;
        if (!key) {
          const sender = findSenderWindowState(_event.sender);
          key = sender?.windowKey;
          console.log('[SessionOverlay] Resize: found sender window key:', key);
        }
        if (!key) {
          console.log('[SessionOverlay] Resize: no key found, cannot resize');
          return { success: false };
        }
        console.log(`[SessionOverlay] Resize: ${key} to ${width}x${height}`);
        const result = resizeOverlayWindow(key, width, height);
        console.log('[SessionOverlay] Resize result:', result);
        return result;
      } catch (error) {
        console.error('[SessionOverlay] IPC session-overlay:resize error:', error);
        return { success: false };
      }
    }
  );

  // Show dialog overlay (full-screen transparent window for dialogs)
  ipcMain.handle(
    'dialog-overlay:show',
    (
      _event,
      { dialogType, dialogProps }: { dialogType: string; dialogProps?: Record<string, unknown> }
    ) => {
      try {
        const sender = findSenderWindowState(_event.sender);
        const sourceKey = sender?.windowKey ?? 'unknown';
        return showDialogOverlay(sourceKey, dialogType, dialogProps);
      } catch (error) {
        console.error('[SessionOverlay] IPC dialog-overlay:show error:', error);
        return { success: false };
      }
    }
  );

  // Hide dialog overlay
  ipcMain.handle('dialog-overlay:hide', _event => {
    try {
      const sender = findSenderWindowState(_event.sender);
      return hideDialogOverlay(sender?.windowKey);
    } catch (error) {
      console.error('[SessionOverlay] IPC dialog-overlay:hide error:', error);
      return { success: false };
    }
  });

  // Show stream dock (floating window on LEFT of overlay)
  ipcMain.handle(
    'stream-dock:show',
    (
      _event,
      {
        streams,
        streamData,
      }: {
        streams: Array<{ streamId: string; type: string; title?: string }>;
        streamData?: Record<string, unknown>;
      }
    ) => {
      try {
        const sender = findSenderWindowState(_event.sender);
        if (!sender) {
          console.log('[SessionOverlay] stream-dock:show - no sender window found');
          return { success: false };
        }
        return showStreamDock(sender.windowKey, streams, streamData);
      } catch (error) {
        console.error('[SessionOverlay] IPC stream-dock:show error:', error);
        return { success: false };
      }
    }
  );

  // Hide stream dock
  ipcMain.handle('stream-dock:hide', _event => {
    try {
      const sender = findSenderWindowState(_event.sender);
      if (!sender) {
        return { success: true };
      }
      return hideStreamDock(sender.windowKey);
    } catch (error) {
      console.error('[SessionOverlay] IPC stream-dock:hide error:', error);
      return { success: false };
    }
  });

  // Close stream dock
  ipcMain.handle('stream-dock:close', _event => {
    try {
      const sender = findSenderWindowState(_event.sender);
      if (!sender) {
        return { success: true };
      }
      return closeStreamDock(sender.windowKey);
    } catch (error) {
      console.error('[SessionOverlay] IPC stream-dock:close error:', error);
      return { success: false };
    }
  });

  // Toggle click-through for stream dock (called from renderer on mouse enter/leave)
  ipcMain.handle('stream-dock:set-ignore-mouse', (_event, ignore: boolean) => {
    try {
      const sender = findSenderWindowState(_event.sender);
      if (sender?.streamDockWindow && !sender.streamDockWindow.isDestroyed()) {
        sender.streamDockWindow.setIgnoreMouseEvents(ignore, { forward: true });
        return { success: true };
      }
      // Also check if sender IS the stream dock window
      for (const ws of state.windows.values()) {
        if (
          ws.streamDockWindow &&
          !ws.streamDockWindow.isDestroyed() &&
          ws.streamDockWindow.webContents === _event.sender
        ) {
          ws.streamDockWindow.setIgnoreMouseEvents(ignore, { forward: true });
          return { success: true };
        }
      }
      return { success: false };
    } catch (error) {
      console.error('[SessionOverlay] IPC stream-dock:set-ignore-mouse error:', error);
      return { success: false };
    }
  });

  // Toggle click-through for session overlay (called from renderer on mouse enter/leave)
  ipcMain.handle('session-overlay:set-ignore-mouse', (_event, ignore: boolean) => {
    try {
      // Find the overlay window that sent this event
      for (const [_key, ws] of state.windows) {
        if (!ws.window.isDestroyed() && ws.window.webContents === _event.sender) {
          ws.window.setIgnoreMouseEvents(ignore, { forward: true });
          return { success: true };
        }
      }
      return { success: false };
    } catch (error) {
      console.error('[SessionOverlay] IPC session-overlay:set-ignore-mouse error:', error);
      return { success: false };
    }
  });

  ipcMain.handle('session-overlay:get-sticky-chat-window', _event => {
    try {
      const sender = findSenderWindowState(_event.sender);
      if (!sender || sender.windowKey === 'preloaded') {
        return { success: false, enabled: false };
      }
      return { success: true, enabled: isStickyChatWindowEnabled(sender) };
    } catch (error) {
      console.error('[SessionOverlay] IPC session-overlay:get-sticky-chat-window error:', error);
      return { success: false, enabled: false };
    }
  });

  ipcMain.handle(
    'session-overlay:set-sticky-chat-window',
    (_event, payload: { enabled?: boolean } | undefined) => {
      try {
        const sender = findSenderWindowState(_event.sender);
        if (!sender || sender.windowKey === 'preloaded') {
          return { success: false, enabled: false };
        }
        const nextEnabled = payload?.enabled === true;
        applyStickyChatWindowState(sender, nextEnabled);
        return { success: true, enabled: nextEnabled };
      } catch (error) {
        console.error('[SessionOverlay] IPC session-overlay:set-sticky-chat-window error:', error);
        return { success: false, enabled: false };
      }
    }
  );

  ipcMain.handle(
    'session-overlay:begin-drag',
    (_event, payload: { screenX: number; screenY: number }) => {
      try {
        for (const ws of state.windows.values()) {
          if (ws.window.isDestroyed() || ws.window.webContents !== _event.sender) {
            continue;
          }
          const [startWindowX, startWindowY] = ws.window.getPosition();
          overlayDragStateByWebContentsId.set(_event.sender.id, {
            startCursorX: payload.screenX,
            startCursorY: payload.screenY,
            startWindowX,
            startWindowY,
          });
          return { success: true };
        }
        return { success: false };
      } catch (error) {
        console.error('[SessionOverlay] IPC session-overlay:begin-drag error:', error);
        return { success: false };
      }
    }
  );

  ipcMain.handle(
    'session-overlay:update-drag',
    (_event, payload: { screenX: number; screenY: number }) => {
      try {
        const dragState = overlayDragStateByWebContentsId.get(_event.sender.id);
        if (!dragState) {
          return { success: false };
        }
        for (const ws of state.windows.values()) {
          if (ws.window.isDestroyed() || ws.window.webContents !== _event.sender) {
            continue;
          }
          const nextX = Math.round(
            dragState.startWindowX + (payload.screenX - dragState.startCursorX)
          );
          const nextY = Math.round(
            dragState.startWindowY + (payload.screenY - dragState.startCursorY)
          );
          ws.window.setPosition(nextX, nextY);
          return { success: true };
        }
        return { success: false };
      } catch (error) {
        console.error('[SessionOverlay] IPC session-overlay:update-drag error:', error);
        return { success: false };
      }
    }
  );

  ipcMain.handle('session-overlay:end-drag', _event => {
    overlayDragStateByWebContentsId.delete(_event.sender.id);
    return { success: true };
  });

  // Toggle click-through for dialog panel (called from renderer on mouse enter/leave)
  ipcMain.handle('dialog-panel:set-ignore-mouse', (_event, ignore: boolean) => {
    try {
      const sender = findSenderWindowState(_event.sender);
      if (sender?.dialogPanelWindow && !sender.dialogPanelWindow.isDestroyed()) {
        sender.dialogPanelWindow.setIgnoreMouseEvents(ignore, { forward: true });
        return { success: true };
      }
      // Also check if sender IS the dialog panel window
      for (const ws of state.windows.values()) {
        if (
          ws.dialogPanelWindow &&
          !ws.dialogPanelWindow.isDestroyed() &&
          ws.dialogPanelWindow.webContents === _event.sender
        ) {
          ws.dialogPanelWindow.setIgnoreMouseEvents(ignore, { forward: true });
          return { success: true };
        }
      }
      return { success: false };
    } catch (error) {
      console.error('[SessionOverlay] IPC dialog-panel:set-ignore-mouse error:', error);
      return { success: false };
    }
  });

  // Check if overlay is focused (for mic routing)
  ipcMain.handle('session-overlay:is-focused', (_event, sessionIdOrKey?: string) => {
    try {
      if (!sessionIdOrKey) {
        const sender = findSenderWindowState(_event.sender);
        if (sender) {
          return { focused: state.focusedWindowKey === sender.windowKey };
        }
      }
      return { focused: isOverlayFocused(sessionIdOrKey ?? '') };
    } catch (error) {
      console.error('[SessionOverlay] IPC session-overlay:is-focused error:', error);
      return { focused: false };
    }
  });

  // Get focused agent ID (for voice routing when multiple agents match wake word)
  ipcMain.handle('session-overlay:get-focused-agent', () => {
    try {
      const agentId = getFocusedAgentId();
      const sessionId = getFocusedSessionId();
      return { agentId, sessionId };
    } catch (error) {
      console.error('[SessionOverlay] IPC session-overlay:get-focused-agent error:', error);
      return { agentId: null, sessionId: null };
    }
  });

  // Forward user message from overlay to main window
  // Now includes agentId for pending sessions
  ipcMain.on(
    'session-overlay:send-message',
    (
      _event,
      { sessionId, agentId, message }: { sessionId?: string; agentId?: string; message: string }
    ) => {
      console.log('🎤 [SessionOverlay:Main] Received send-message from overlay:', {
        sessionId,
        agentId,
        messagePreview: message?.slice(0, 50),
      });
      if (!mainWindow.isDestroyed()) {
        // Find sender window to get agentId if not provided
        const sender = findSenderWindowState(_event.sender);
        const forwardedData = {
          sessionId: sessionId ?? sender?.sessionId,
          agentId: agentId ?? sender?.agentId,
          message,
          summonedViaWakeWord: sender?.wakeWordDetected === true,
        };
        console.log('🎤 [SessionOverlay:Main] Forwarding to main window:', {
          sessionId: forwardedData.sessionId,
          agentId: forwardedData.agentId,
          messagePreview: forwardedData.message?.slice(0, 50),
          summonedViaWakeWord: forwardedData.summonedViaWakeWord,
        });
        mainWindow.webContents.send('session-overlay:user-message', forwardedData);
      } else {
        console.warn('🎤 [SessionOverlay:Main] Main window destroyed, cannot forward message');
      }
    }
  );

  // Handle exit request from overlay (close specific window)
  // This is for the X button - just closes the overlay without transferring to main app
  // Also stops voice session so wake word summon can create a fresh session
  ipcMain.on('session-overlay:exit', (_event, sessionIdOrKey?: string) => {
    // Get sender window info for voice stopping
    const sender = findSenderWindowState(_event.sender);

    // Stop voice session so summon listener can take over
    if (sender?.sessionId && sender?.agentId && !mainWindow.isDestroyed()) {
      console.log('[SessionOverlay] Stopping voice session on exit:', {
        sessionId: sender.sessionId,
        agentId: sender.agentId,
      });
      mainWindow.webContents.send('session-overlay:voice-command', {
        sessionId: sender.sessionId,
        agentId: sender.agentId,
        command: 'stop',
      });
    }

    // Get key from the sender window if not provided
    if (!sessionIdOrKey) {
      sessionIdOrKey = sender?.windowKey;
    }

    // macOS behavior: when the focused overlay closes, Electron may activate/focus another window
    // from the same app (typically the main window). For overlay use cases on top of other apps,
    // that feels like "stealing focus" from the underlying app.
    //
    // To keep focus restoration independent, temporarily make the main window unfocusable while
    // the overlay is closing, so macOS can return focus to the previously active application.
    const shouldPreventMainFocus =
      process.platform === 'darwin' &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      !mainWindow.isFocused();

    if (shouldPreventMainFocus) {
      try {
        mainWindow.setFocusable(false);
      } catch {
        // Ignore: setFocusable may not be supported on some builds/platforms.
      }
    }

    const restoreMainFocusable = () => {
      if (!shouldPreventMainFocus || mainWindow.isDestroyed()) return;
      // Delay a tick to let window closing / focus changes settle before re-enabling focus.
      setTimeout(() => {
        if (mainWindow.isDestroyed()) return;
        try {
          mainWindow.setFocusable(true);
        } catch {
          // Ignore.
        }
      }, 250);
    };

    if (shouldPreventMainFocus) {
      // Failsafe: if overlay shutdown stalls, never leave the main window in a
      // non-focusable state for more than a short period.
      setTimeout(() => {
        if (mainWindow.isDestroyed()) return;
        try {
          mainWindow.setFocusable(true);
        } catch {
          // Ignore.
        }
      }, 1500);
    }

    if (sessionIdOrKey) {
      // Just close the overlay - do NOT restore dialog in main app
      // Pass skipRestore=true to prevent main window from restoring the dialog
      void disableSessionOverlay(mainWindow, sessionIdOrKey, { skipRestore: true }).finally(
        restoreMainFocusable
      );
    } else {
      restoreMainFocusable();
    }
  });

  // Handle minimize request from overlay (hide to dock)
  // Also stops voice session so wake word summon can create a fresh session
  ipcMain.on('session-overlay:minimize', _event => {
    const sender = findSenderWindowState(_event.sender);
    if (sender && !sender.window.isDestroyed()) {
      // Stop voice session so summon listener can take over
      if (sender.sessionId && sender.agentId && !mainWindow.isDestroyed()) {
        console.log('[SessionOverlay] Stopping voice session on minimize:', {
          sessionId: sender.sessionId,
          agentId: sender.agentId,
        });
        mainWindow.webContents.send('session-overlay:voice-command', {
          sessionId: sender.sessionId,
          agentId: sender.agentId,
          command: 'stop',
        });
      }
      sender.window.minimize();
    }
  });

  // Handle voice input start request from overlay
  ipcMain.on('session-overlay:start-voice', _event => {
    const sender = findSenderWindowState(_event.sender);
    if (!sender) {
      console.warn('[SessionOverlay] Could not find sender window state for start-voice');
      return;
    }
    // Skip if from preloaded window (not yet assigned to a session)
    if (!sender.sessionId || !sender.agentId) {
      console.log('[SessionOverlay] Ignoring start-voice from preloaded/uninitialized window');
      return;
    }
    if (mainWindow.isDestroyed()) {
      console.warn('[SessionOverlay] Main window is destroyed, cannot forward voice command');
      return;
    }
    console.log('[SessionOverlay] Forwarding voice-command to main window:', {
      sessionId: sender.sessionId,
      agentId: sender.agentId,
      command: 'start',
      summonedViaWakeWord: sender.wakeWordDetected === true,
    });
    mainWindow.webContents.send('session-overlay:voice-command', {
      sessionId: sender.sessionId,
      agentId: sender.agentId,
      command: 'start',
      summonedViaWakeWord: sender.wakeWordDetected === true,
    });
  });

  // Handle voice input stop request from overlay
  ipcMain.on('session-overlay:stop-voice', _event => {
    const sender = findSenderWindowState(_event.sender);
    if (!sender) {
      return;
    }
    // Skip if from preloaded window (not yet assigned to a session)
    if (!sender.sessionId || !sender.agentId) {
      return;
    }
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('session-overlay:voice-command', {
        sessionId: sender.sessionId,
        agentId: sender.agentId,
        command: 'stop',
      });
    }
  });

  // Handle toggle fullscreen (minimize overlay back to in-app dialog)
  ipcMain.handle('session-overlay:toggle-fullscreen', async _event => {
    try {
      const sender = findSenderWindowState(_event.sender);
      if (sender) {
        // Close the overlay first - this triggers beforeunload which flushes
        // the BroadcastChannel sync to ensure frames are synced to main window.
        await disableSessionOverlay(mainWindow, sender.windowKey);

        // Delay to ensure BroadcastChannel message is fully processed by main window.
        // BroadcastChannel postMessage is async - the main window's event loop needs
        // time to receive and apply the state update before we tell it to open dialog.
        await new Promise(resolve => setTimeout(resolve, 150));

        // Now send event to main window - frames should be available in store
        if (!mainWindow.isDestroyed()) {
          mainWindow.webContents.send('session-overlay:expand-to-main', {
            sessionId: sender.sessionId,
            agentId: sender.agentId,
          });
        }
        // Focus the main window after closing the overlay
        if (!mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        }
        return true;
      }
      return false;
    } catch (error) {
      console.error('[SessionOverlay] IPC session-overlay:toggle-fullscreen error:', error);
      return false;
    }
  });

  // Handle opening a stream in the main app (closes overlay and expands stream in main window)
  ipcMain.handle(
    'session-overlay:open-stream-in-main',
    async (
      _event,
      {
        sessionId,
        agentId,
        streamId,
      }: { sessionId: string | null; agentId: string; streamId: string }
    ) => {
      try {
        const sender = findSenderWindowState(_event.sender);
        if (sender) {
          // Close the overlay first - this triggers beforeunload which flushes
          // the BroadcastChannel sync to ensure frames are synced to main window.
          await disableSessionOverlay(mainWindow, sender.windowKey);

          // Delay to ensure BroadcastChannel message is fully processed by main window.
          // BroadcastChannel postMessage is async - the main window's event loop needs
          // time to receive and apply the state update before we tell it to open dialog.
          await new Promise(resolve => setTimeout(resolve, 150));

          // Now send event to main window - frames should be available in store
          if (!mainWindow.isDestroyed()) {
            mainWindow.webContents.send('session-overlay:open-stream', {
              sessionId,
              agentId,
              streamId,
            });
          }

          // Focus the main window
          if (!mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.focus();
          }
          return { success: true };
        }
        return { success: false };
      } catch (error) {
        console.error('[SessionOverlay] IPC session-overlay:open-stream-in-main error:', error);
        return { success: false };
      }
    }
  );

  // Handle tool approval from overlay
  ipcMain.on(
    'session-overlay:approve-tool',
    (
      _event,
      {
        toolExecutionId,
        tool,
        targetSessionId,
      }: { toolExecutionId: string; tool: unknown; targetSessionId: string }
    ) => {
      const sender = findSenderWindowState(_event.sender);
      if (!mainWindow.isDestroyed() && sender) {
        mainWindow.webContents.send('session-overlay:tool-action', {
          sessionId: sender.sessionId,
          agentId: sender.agentId,
          action: 'approve',
          toolExecutionId,
          tool,
          targetSessionId,
        });
      }
    }
  );

  // Handle tool rejection from overlay
  ipcMain.on(
    'session-overlay:reject-tool',
    (
      _event,
      {
        toolExecutionId,
        reason,
        targetSessionId,
      }: { toolExecutionId: string; reason?: string; targetSessionId: string }
    ) => {
      const sender = findSenderWindowState(_event.sender);
      if (!mainWindow.isDestroyed() && sender) {
        mainWindow.webContents.send('session-overlay:tool-action', {
          sessionId: sender.sessionId,
          agentId: sender.agentId,
          action: 'reject',
          toolExecutionId,
          reason,
          targetSessionId,
        });
      }
    }
  );

  // Forward session events from main window to overlay (by sessionId or agentId)
  ipcMain.on(
    'avatar-mode:forward-event',
    (
      _event,
      {
        sessionId,
        agentId,
        eventType,
        payload,
      }: { sessionId?: string; agentId?: string; eventType: string; payload: unknown }
    ) => {
      if (sessionId) {
        forwardSessionEventToOverlay(sessionId, eventType, payload);
      } else if (agentId) {
        forwardSessionEventByAgentId(agentId, eventType, payload);
      }

      // Intentionally no automatic window closing on session events.
      // Overlay windows must only close via explicit user action (X button)
      // or explicit close commands.
    }
  );

  // Preload overlay window handler
  ipcMain.handle('avatar-mode:preload', async () => {
    try {
      await preloadOverlayWindow();
      return { success: true };
    } catch (error) {
      console.error('[SessionOverlay] IPC avatar-mode:preload error:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  });

  console.log('[SessionOverlay] IPC handlers registered (multi-window support with lazy sessions)');

  const shouldPreloadImmediately = process.env.AGLIT_ENABLE_SESSION_OVERLAY_PRELOAD === '1';
  const shouldSkipDeferredPreload = process.env.AGLIT_DISABLE_SESSION_OVERLAY_PRELOAD === '1';
  if (shouldPreloadImmediately) {
    void preloadOverlayWindow();
  } else if (!shouldSkipDeferredPreload) {
    // Loading the overlay renderer synchronously during desktop initialization can delay the
    // main window. Start it shortly after that renderer finishes instead, so the first explicit
    // windowed-chat click can reuse a ready hidden window.
    const scheduleDeferredPreload = () => {
      const timer = setTimeout(() => {
        if (!mainWindow.isDestroyed()) {
          void preloadOverlayWindow();
        }
      }, DEFERRED_PRELOAD_DELAY_MS);
      mainWindow.once('closed', () => clearTimeout(timer));
    };

    if (mainWindow.webContents.isLoadingMainFrame()) {
      mainWindow.webContents.once('did-finish-load', scheduleDeferredPreload);
    } else {
      scheduleDeferredPreload();
    }
  }
}

export function broadcastOverlayFocusState(focused: boolean): void {
  if (!focused) {
    state.focusedWindowKey = null;
  }
  for (const windowState of state.windows.values()) {
    if (windowState.window.isDestroyed()) {
      continue;
    }
    windowState.window.webContents.send('session-overlay:focus', { focused });
  }
}
