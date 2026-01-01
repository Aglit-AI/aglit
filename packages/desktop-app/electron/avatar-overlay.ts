/**
 * Avatar Overlay Module
 *
 * Manages multiple floating avatar overlay windows that appear on top of all applications.
 * Features:
 * - Multiple windows: One per session, keyed by sessionId
 * - Focus tracking: Only the focused window receives microphone input
 * - Dynamic resize: Windows can expand/contract for dialog panels
 */

import { BrowserWindow, ipcMain, screen, app } from 'electron';
import * as path from 'path';

// Mode for the overlay window (chat = text only, speak = avatar mode)
type OverlayMode = 'chat' | 'speak';

// State for a single avatar overlay window
interface AvatarWindowState {
  window: BrowserWindow;
  agentId: string;
  sessionId: string | null; // null when session not yet created
  windowKey: string; // stable key for the window (agentId-based when no sessionId)
  position: { x: number; y: number };
  size: { width: number; height: number };
  mode: OverlayMode;
}

// Global state for all overlay windows
interface AvatarOverlayManagerState {
  windows: Map<string, AvatarWindowState>; // keyed by windowKey
  focusedWindowKey: string | null; // which window has focus (gets mic input)
  nextWindowOffset: number; // offset for cascading new windows
}

const state: AvatarOverlayManagerState = {
  windows: new Map(),
  focusedWindowKey: null,
  nextWindowOffset: 0,
};

// Window dimensions
const AVATAR_WINDOW_WIDTH = 320;
const AVATAR_WINDOW_HEIGHT = 500;
const AVATAR_WINDOW_MARGIN = 16;
const WINDOW_CASCADE_OFFSET = 30; // Offset each new window by this amount

// Expanded width when dialog panel is visible
const AVATAR_WINDOW_EXPANDED_WIDTH = 520;

/**
 * Get the preload script path for avatar overlay
 */
function getPreloadPath(): string {
  return path.join(__dirname, 'preload-avatar-overlay.js');
}

/**
 * Get the HTML path for avatar overlay
 */
function getAvatarHtmlPath(): string {
  const isDev = !app.isPackaged;
  if (isDev) {
    return path.join(__dirname, '..', 'avatar-overlay.html');
  }
  return path.join(__dirname, '..', 'avatar-overlay.html');
}

/**
 * Calculate position for a new avatar window (cascading from bottom-right)
 */
function getNextWindowPosition(): { x: number; y: number } {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.workAreaSize;
  const { x: workAreaX, y: workAreaY } = primaryDisplay.workArea;

  const baseX = workAreaX + width - AVATAR_WINDOW_WIDTH - AVATAR_WINDOW_MARGIN;
  const baseY = workAreaY + height - AVATAR_WINDOW_HEIGHT - AVATAR_WINDOW_MARGIN;

  // Cascade windows diagonally
  const offset = state.nextWindowOffset * WINDOW_CASCADE_OFFSET;
  state.nextWindowOffset = (state.nextWindowOffset + 1) % 5; // Reset after 5 windows

  return {
    x: baseX - offset,
    y: baseY - offset,
  };
}

/**
 * Generate a window key from agentId and optional sessionId
 */
function generateWindowKey(agentId: string, sessionId: string | null): string {
  return sessionId ?? `pending:${agentId}`;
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
    alwaysOnTop: true,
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

  avatarWindow.setAlwaysOnTop(true, 'floating');

  // Track focus changes for microphone routing
  avatarWindow.on('focus', () => {
    state.focusedWindowKey = windowKey;
    console.log(`[AvatarOverlay] Window focused: ${windowKey}`);
  });

  avatarWindow.on('blur', () => {
    // Only clear if this window was the focused one
    if (state.focusedWindowKey === windowKey) {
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
    state.windows.delete(windowKey);
    if (state.focusedWindowKey === windowKey) {
      state.focusedWindowKey = null;
    }
    console.log(`[AvatarOverlay] Window closed: ${windowKey}`);
  });

  return avatarWindow;
}

/**
 * Enable avatar overlay for a session (sessionId is optional - can be set later)
 */
export async function enableAvatarOverlay(
  mainWindow: BrowserWindow,
  agentId: string,
  sessionId: string | null = null,
  mode: OverlayMode = 'speak'
): Promise<{ success: boolean; error?: string; windowKey: string }> {
  try {
    const windowKey = generateWindowKey(agentId, sessionId);

    // Check if window already exists for this key
    const existing = state.windows.get(windowKey);
    if (existing && !existing.window.isDestroyed()) {
      existing.window.focus();
      return { success: true, windowKey };
    }

    // Also check for pending window if sessionId provided (might need to update key)
    if (sessionId) {
      const pendingKey = generateWindowKey(agentId, null);
      const pendingWindow = state.windows.get(pendingKey);
      if (pendingWindow && !pendingWindow.window.isDestroyed()) {
        // Update the existing pending window with the session ID
        pendingWindow.sessionId = sessionId;
        pendingWindow.windowKey = windowKey;
        state.windows.delete(pendingKey);
        state.windows.set(windowKey, pendingWindow);
        if (state.focusedWindowKey === pendingKey) {
          state.focusedWindowKey = windowKey;
        }
        // Notify the overlay of the session ID
        pendingWindow.window.webContents.send('avatar-overlay:session-updated', { sessionId });
        pendingWindow.window.focus();
        console.log(`[AvatarOverlay] Updated pending window with session: ${sessionId}`);
        return { success: true, windowKey };
      }
    }

    // Create new window
    const avatarWindow = createAvatarWindow(windowKey, agentId);

    // Store window state
    const [x, y] = avatarWindow.getPosition();
    const [width, height] = avatarWindow.getSize();
    state.windows.set(windowKey, {
      window: avatarWindow,
      agentId,
      sessionId,
      windowKey,
      position: { x, y },
      size: { width, height },
      mode,
    });

    // Load the avatar overlay HTML
    const htmlPath = getAvatarHtmlPath();
    const isDev = !app.isPackaged;

    if (isDev) {
      const devServerUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
      await avatarWindow.loadURL(`${devServerUrl}/avatar-overlay.html`);
    } else {
      await avatarWindow.loadFile(htmlPath);
    }

    // Wait for the page to fully load before sending init
    // This ensures the React component has mounted and registered listeners
    await new Promise<void>(resolve => {
      if (avatarWindow.webContents.isLoading()) {
        avatarWindow.webContents.once('did-finish-load', () => resolve());
      } else {
        resolve();
      }
    });

    // Send initial state to the overlay immediately (no delay needed)
    avatarWindow.webContents.send('avatar-overlay:init', {
      agentId,
      sessionId, // may be null
      mode,
    });

    // Focus the new window
    avatarWindow.focus();
    state.focusedWindowKey = windowKey;

    console.log(
      `[AvatarOverlay] Window created: ${windowKey} (sessionId: ${sessionId ?? 'pending'})`
    );
    return { success: true, windowKey };
  } catch (error) {
    console.error('[AvatarOverlay] Failed to enable avatar overlay:', error);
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
  const pendingKey = generateWindowKey(agentId, null);
  const windowState = state.windows.get(pendingKey);

  if (!windowState || windowState.window.isDestroyed()) {
    // Maybe it was already updated or window doesn't exist
    return { success: false };
  }

  // Update the window state
  const newKey = generateWindowKey(agentId, sessionId);
  windowState.sessionId = sessionId;
  windowState.windowKey = newKey;

  // Re-key the window in the map
  state.windows.delete(pendingKey);
  state.windows.set(newKey, windowState);

  // Update focused window key if needed
  if (state.focusedWindowKey === pendingKey) {
    state.focusedWindowKey = newKey;
  }

  // Notify the overlay window
  windowState.window.webContents.send('avatar-overlay:session-updated', { sessionId });

  console.log(`[AvatarOverlay] Session updated: ${pendingKey} -> ${newKey}`);
  return { success: true };
}

/**
 * Disable avatar overlay for a specific session or by window key
 */
export async function disableAvatarOverlay(
  mainWindow: BrowserWindow,
  sessionIdOrKey?: string
): Promise<{ success: boolean }> {
  try {
    const closedInfo: { sessionId: string | null; agentId: string }[] = [];

    if (sessionIdOrKey) {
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

      if (windowState && !windowState.window.isDestroyed()) {
        windowState.window.close();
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
          ws.window.close();
        }
        closedInfo.push({ sessionId: ws.sessionId, agentId: ws.agentId });
      }
      state.windows.clear();
      state.focusedWindowKey = null;
    }

    // Notify main window that overlays were closed (so it can restore dialog)
    if (!mainWindow.isDestroyed() && closedInfo.length > 0) {
      for (const info of closedInfo) {
        mainWindow.webContents.send('avatar-overlay:closed', {
          sessionId: info.sessionId,
          agentId: info.agentId,
        });
      }
    }

    return { success: true };
  } catch (error) {
    console.error('[AvatarOverlay] Failed to disable avatar overlay:', error);
    return { success: false };
  }
}

/**
 * Find window state by sessionId or windowKey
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
  const [currentX] = win.getPosition();

  // When expanding, shift window left to keep right edge in place
  const currentWidth = windowState.size.width;
  const widthDelta = width - currentWidth;
  const newX = currentX - widthDelta;

  win.setBounds({
    x: newX,
    y: windowState.position.y,
    width,
    height,
  });

  windowState.size = { width, height };
  windowState.position.x = newX;

  return { success: true };
}

/**
 * Forward a session event to the appropriate overlay window
 */
export function forwardSessionEventToOverlay(
  sessionIdOrKey: string,
  eventType: string,
  payload: unknown
): void {
  const windowState = findWindowState(sessionIdOrKey);
  if (!windowState || windowState.window.isDestroyed()) {
    return;
  }

  windowState.window.webContents.send('avatar-overlay:session-event', {
    type: eventType,
    payload,
  });
}

/**
 * Forward a session event to overlay by agentId (for pending windows)
 */
export function forwardSessionEventByAgentId(
  agentId: string,
  eventType: string,
  payload: unknown
): void {
  // Try pending window first
  const pendingKey = generateWindowKey(agentId, null);
  let windowState = state.windows.get(pendingKey);

  // If not found, search by agentId
  if (!windowState) {
    for (const [_key, ws] of state.windows) {
      if (ws.agentId === agentId) {
        windowState = ws;
        break;
      }
    }
  }

  if (!windowState || windowState.window.isDestroyed()) {
    return;
  }

  windowState.window.webContents.send('avatar-overlay:session-event', {
    type: eventType,
    payload,
  });
}

/**
 * Get state for a specific overlay or all overlays
 */
export function getAvatarOverlayState(sessionIdOrKey?: string): {
  isActive: boolean;
  agentId: string | null;
  sessionId: string | null;
  mode?: 'chat' | 'speak';
  position: { x: number; y: number };
  isFocused: boolean;
  windowCount: number;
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
      };
    }
  }

  // Return general state - find focused window's info
  let focusedAgentId: string | null = null;
  let focusedSessionId: string | null = null;
  let focusedMode: 'chat' | 'speak' | undefined;
  if (state.focusedWindowKey) {
    const focused = state.windows.get(state.focusedWindowKey);
    if (focused) {
      focusedAgentId = focused.agentId;
      focusedSessionId = focused.sessionId;
      focusedMode = focused.mode;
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
 */
function findSenderWindowState(sender: Electron.WebContents): AvatarWindowState | null {
  for (const [_key, ws] of state.windows) {
    if (!ws.window.isDestroyed() && ws.window.webContents === sender) {
      return ws;
    }
  }
  return null;
}

/**
 * Setup IPC handlers for avatar overlay
 */
export function setupAvatarModeHandlers(mainWindow: BrowserWindow): void {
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
      }: {
        agentId: string;
        sessionId?: string | null;
        mode?: 'chat' | 'speak';
        agentName?: string;
        introductionPhrases?: string[];
        examplePhrases?: string[];
      }
    ) => {
      const result = await enableAvatarOverlay(
        mainWindow,
        agentId,
        sessionId ?? null,
        mode ?? 'speak'
      );

      // If agent info was provided, send it to the overlay
      if (result.success && agentName) {
        const windowState = findWindowStateByAgent(agentId);
        if (windowState && !windowState.window.isDestroyed()) {
          // Small delay to ensure overlay has mounted
          setTimeout(() => {
            windowState.window.webContents.send('avatar-overlay:session-event', {
              type: 'agent_info',
              payload: { name: agentName, introductionPhrases, examplePhrases },
            });
            console.log('[AvatarOverlay] Sent initial agent info:', { agentId, agentName });
          }, 100);
        }
      }

      return result;
    }
  );

  // Update session ID for a pending overlay window
  ipcMain.handle(
    'avatar-mode:update-session',
    (_event, { agentId, sessionId }: { agentId: string; sessionId: string }) => {
      return updateOverlaySession(agentId, sessionId);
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
      }: {
        agentId: string;
        name: string;
        introductionPhrases?: string[];
        examplePhrases?: string[];
      }
    ) => {
      // Find overlay window for this agent
      const windowState = findWindowStateByAgent(agentId);
      if (!windowState || windowState.window.isDestroyed()) {
        return { success: false };
      }

      // Send agent info event to the overlay
      windowState.window.webContents.send('avatar-overlay:session-event', {
        type: 'agent_info',
        payload: { name, introductionPhrases, examplePhrases },
      });

      console.log('[AvatarOverlay] Sent agent info:', { agentId, name });
      return { success: true };
    }
  );

  // Disable avatar overlay mode (specific session/key or all)
  ipcMain.handle('avatar-mode:disable', async (_event, sessionIdOrKey?: string) => {
    return disableAvatarOverlay(mainWindow, sessionIdOrKey);
  });

  // Get avatar overlay state - identify calling window if no sessionId provided
  ipcMain.handle('avatar-mode:get-state', (_event, sessionIdOrKey?: string) => {
    // If no sessionIdOrKey, try to find the window that called this
    if (!sessionIdOrKey) {
      const sender = findSenderWindowState(_event.sender);
      if (sender) {
        sessionIdOrKey = sender.windowKey;
      }
    }
    return getAvatarOverlayState(sessionIdOrKey);
  });

  // Resize overlay window (accepts sessionId, windowKey, or finds from sender)
  ipcMain.handle(
    'avatar-overlay:resize',
    (
      _event,
      { sessionId, width, height }: { sessionId?: string; width: number; height: number }
    ) => {
      // If no sessionId, find from sender
      let key = sessionId;
      if (!key) {
        const sender = findSenderWindowState(_event.sender);
        key = sender?.windowKey;
      }
      if (!key) return { success: false };
      return resizeOverlayWindow(key, width, height);
    }
  );

  // Check if overlay is focused (for mic routing)
  ipcMain.handle('avatar-overlay:is-focused', (_event, sessionIdOrKey?: string) => {
    if (!sessionIdOrKey) {
      const sender = findSenderWindowState(_event.sender);
      if (sender) {
        return { focused: state.focusedWindowKey === sender.windowKey };
      }
    }
    return { focused: isOverlayFocused(sessionIdOrKey ?? '') };
  });

  // Forward user message from overlay to main window
  // Now includes agentId for pending sessions
  ipcMain.on(
    'avatar-overlay:send-message',
    (
      _event,
      { sessionId, agentId, message }: { sessionId?: string; agentId?: string; message: string }
    ) => {
      if (!mainWindow.isDestroyed()) {
        // Find sender window to get agentId if not provided
        const sender = findSenderWindowState(_event.sender);
        mainWindow.webContents.send('avatar-overlay:user-message', {
          sessionId: sessionId ?? sender?.sessionId,
          agentId: agentId ?? sender?.agentId,
          message,
        });
      }
    }
  );

  // Handle exit request from overlay (close specific window)
  ipcMain.on('avatar-overlay:exit', (_event, sessionIdOrKey?: string) => {
    // Get key from the sender window if not provided
    if (!sessionIdOrKey) {
      const sender = findSenderWindowState(_event.sender);
      sessionIdOrKey = sender?.windowKey;
    }
    if (sessionIdOrKey) {
      void disableAvatarOverlay(mainWindow, sessionIdOrKey).then(() => {
        // Focus the main window after closing the overlay
        if (!mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        }
      });
    }
  });

  // Handle voice input start request from overlay
  ipcMain.on('avatar-overlay:start-voice', _event => {
    const sender = findSenderWindowState(_event.sender);
    if (!mainWindow.isDestroyed() && sender) {
      mainWindow.webContents.send('avatar-overlay:voice-command', {
        sessionId: sender.sessionId,
        agentId: sender.agentId,
        command: 'start',
      });
    }
  });

  // Handle voice input stop request from overlay
  ipcMain.on('avatar-overlay:stop-voice', _event => {
    const sender = findSenderWindowState(_event.sender);
    if (!mainWindow.isDestroyed() && sender) {
      mainWindow.webContents.send('avatar-overlay:voice-command', {
        sessionId: sender.sessionId,
        agentId: sender.agentId,
        command: 'stop',
      });
    }
  });

  // Handle toggle fullscreen (minimize overlay back to in-app dialog)
  ipcMain.handle('avatar-overlay:toggle-fullscreen', async _event => {
    const sender = findSenderWindowState(_event.sender);
    if (sender) {
      await disableAvatarOverlay(mainWindow, sender.windowKey);
      // Focus the main window after closing the overlay
      if (!mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
      return true;
    }
    return false;
  });

  // Handle tool approval from overlay
  ipcMain.on(
    'avatar-overlay:approve-tool',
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
        mainWindow.webContents.send('avatar-overlay:tool-action', {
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
    'avatar-overlay:reject-tool',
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
        mainWindow.webContents.send('avatar-overlay:tool-action', {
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
    }
  );

  console.log('[AvatarOverlay] IPC handlers registered (multi-window support with lazy sessions)');
}
