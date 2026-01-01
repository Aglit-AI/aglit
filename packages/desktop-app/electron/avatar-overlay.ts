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

// State for a single avatar overlay window
interface AvatarWindowState {
  window: BrowserWindow;
  agentId: string;
  sessionId: string;
  position: { x: number; y: number };
  size: { width: number; height: number };
}

// Global state for all overlay windows
interface AvatarOverlayManagerState {
  windows: Map<string, AvatarWindowState>; // keyed by sessionId
  focusedSessionId: string | null; // which window has focus (gets mic input)
  nextWindowOffset: number; // offset for cascading new windows
}

const state: AvatarOverlayManagerState = {
  windows: new Map(),
  focusedSessionId: null,
  nextWindowOffset: 0,
};

// Window dimensions
const AVATAR_WINDOW_WIDTH = 320;
const AVATAR_WINDOW_HEIGHT = 400;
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
 * Create an avatar overlay window for a session
 */
function createAvatarWindow(
  sessionId: string,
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
    state.focusedSessionId = sessionId;
    console.log(`[AvatarOverlay] Window focused: ${sessionId}`);
  });

  avatarWindow.on('blur', () => {
    // Only clear if this window was the focused one
    if (state.focusedSessionId === sessionId) {
      // Don't immediately clear - another overlay might be getting focus
      setTimeout(() => {
        // Check if any overlay window is now focused
        let anyFocused = false;
        for (const [sid, ws] of state.windows) {
          if (!ws.window.isDestroyed() && ws.window.isFocused()) {
            state.focusedSessionId = sid;
            anyFocused = true;
            break;
          }
        }
        if (!anyFocused) {
          state.focusedSessionId = null;
        }
      }, 100);
    }
  });

  // Track position changes
  avatarWindow.on('moved', () => {
    const windowState = state.windows.get(sessionId);
    if (windowState) {
      const [x, y] = avatarWindow.getPosition();
      windowState.position = { x, y };
    }
  });

  // Clean up on close
  avatarWindow.on('closed', () => {
    state.windows.delete(sessionId);
    if (state.focusedSessionId === sessionId) {
      state.focusedSessionId = null;
    }
    console.log(`[AvatarOverlay] Window closed: ${sessionId}`);
  });

  return avatarWindow;
}

/**
 * Enable avatar overlay for a session
 */
export async function enableAvatarOverlay(
  mainWindow: BrowserWindow,
  agentId: string,
  sessionId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    // Check if window already exists for this session
    const existing = state.windows.get(sessionId);
    if (existing && !existing.window.isDestroyed()) {
      existing.window.focus();
      return { success: true };
    }

    // Create new window
    const avatarWindow = createAvatarWindow(sessionId, agentId);

    // Store window state
    const [x, y] = avatarWindow.getPosition();
    const [width, height] = avatarWindow.getSize();
    state.windows.set(sessionId, {
      window: avatarWindow,
      agentId,
      sessionId,
      position: { x, y },
      size: { width, height },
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

    // Small delay to ensure React has mounted
    await new Promise(resolve => setTimeout(resolve, 100));

    // Send initial state to the overlay
    avatarWindow.webContents.send('avatar-overlay:init', {
      agentId,
      sessionId,
    });

    // Focus the new window
    avatarWindow.focus();
    state.focusedSessionId = sessionId;

    console.log(`[AvatarOverlay] Window created: ${sessionId}`);
    return { success: true };
  } catch (error) {
    console.error('[AvatarOverlay] Failed to enable avatar overlay:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Disable avatar overlay for a specific session
 */
export async function disableAvatarOverlay(
  mainWindow: BrowserWindow,
  sessionId?: string
): Promise<{ success: boolean }> {
  try {
    const closedSessions: string[] = [];

    if (sessionId) {
      // Close specific window
      const windowState = state.windows.get(sessionId);
      if (windowState && !windowState.window.isDestroyed()) {
        windowState.window.close();
      }
      state.windows.delete(sessionId);
      if (state.focusedSessionId === sessionId) {
        state.focusedSessionId = null;
      }
      closedSessions.push(sessionId);
    } else {
      // Close all windows
      for (const [sid, ws] of state.windows) {
        if (!ws.window.isDestroyed()) {
          ws.window.close();
        }
        closedSessions.push(sid);
      }
      state.windows.clear();
      state.focusedSessionId = null;
    }

    // Notify main window that overlays were closed (so it can restore dialog)
    if (!mainWindow.isDestroyed() && closedSessions.length > 0) {
      for (const sid of closedSessions) {
        mainWindow.webContents.send('avatar-overlay:closed', { sessionId: sid });
      }
    }

    return { success: true };
  } catch (error) {
    console.error('[AvatarOverlay] Failed to disable avatar overlay:', error);
    return { success: false };
  }
}

/**
 * Resize an overlay window (for dialog panel expansion)
 */
export function resizeOverlayWindow(
  sessionId: string,
  width: number,
  height: number
): { success: boolean } {
  const windowState = state.windows.get(sessionId);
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
  sessionId: string,
  eventType: string,
  payload: unknown
): void {
  const windowState = state.windows.get(sessionId);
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
export function getAvatarOverlayState(sessionId?: string): {
  isActive: boolean;
  agentId: string | null;
  sessionId: string | null;
  position: { x: number; y: number };
  isFocused: boolean;
  windowCount: number;
} {
  if (sessionId) {
    const windowState = state.windows.get(sessionId);
    if (windowState) {
      return {
        isActive: true,
        agentId: windowState.agentId,
        sessionId: windowState.sessionId,
        position: windowState.position,
        isFocused: state.focusedSessionId === sessionId,
        windowCount: state.windows.size,
      };
    }
  }

  // Return general state
  return {
    isActive: state.windows.size > 0,
    agentId: null,
    sessionId: state.focusedSessionId,
    position: { x: -1, y: -1 },
    isFocused: false,
    windowCount: state.windows.size,
  };
}

/**
 * Check if a session's overlay window is focused (for mic routing)
 */
export function isOverlayFocused(sessionId: string): boolean {
  return state.focusedSessionId === sessionId;
}

/**
 * Get the currently focused session ID
 */
export function getFocusedSessionId(): string | null {
  return state.focusedSessionId;
}

/**
 * Setup IPC handlers for avatar overlay
 */
export function setupAvatarModeHandlers(mainWindow: BrowserWindow): void {
  // Enable avatar overlay mode
  ipcMain.handle(
    'avatar-mode:enable',
    async (_event, { agentId, sessionId }: { agentId: string; sessionId: string }) => {
      return enableAvatarOverlay(mainWindow, agentId, sessionId);
    }
  );

  // Disable avatar overlay mode (specific session or all)
  ipcMain.handle('avatar-mode:disable', async (_event, sessionId?: string) => {
    return disableAvatarOverlay(mainWindow, sessionId);
  });

  // Get avatar overlay state
  ipcMain.handle('avatar-mode:get-state', (_event, sessionId?: string) => {
    return getAvatarOverlayState(sessionId);
  });

  // Resize overlay window
  ipcMain.handle(
    'avatar-overlay:resize',
    (
      _event,
      { sessionId, width, height }: { sessionId: string; width: number; height: number }
    ) => {
      return resizeOverlayWindow(sessionId, width, height);
    }
  );

  // Check if overlay is focused (for mic routing)
  ipcMain.handle('avatar-overlay:is-focused', (_event, sessionId: string) => {
    return { focused: isOverlayFocused(sessionId) };
  });

  // Forward user message from overlay to main session
  ipcMain.on(
    'avatar-overlay:send-message',
    (_event, { sessionId, message }: { sessionId: string; message: string }) => {
      if (!mainWindow.isDestroyed()) {
        mainWindow.webContents.send('avatar-overlay:user-message', { sessionId, message });
      }
    }
  );

  // Handle exit request from overlay (close specific window)
  ipcMain.on('avatar-overlay:exit', (_event, sessionId?: string) => {
    // Get sessionId from the sender window if not provided
    if (!sessionId) {
      for (const [sid, ws] of state.windows) {
        if (!ws.window.isDestroyed() && ws.window.webContents === _event.sender) {
          sessionId = sid;
          break;
        }
      }
    }
    if (sessionId) {
      void disableAvatarOverlay(mainWindow, sessionId);
    }
  });

  // Handle voice input start request from overlay
  ipcMain.on('avatar-overlay:start-voice', _event => {
    // Find which window sent this
    let senderSessionId: string | null = null;
    for (const [sid, ws] of state.windows) {
      if (!ws.window.isDestroyed() && ws.window.webContents === _event.sender) {
        senderSessionId = sid;
        break;
      }
    }

    if (!mainWindow.isDestroyed() && senderSessionId) {
      mainWindow.webContents.send('avatar-overlay:voice-command', {
        sessionId: senderSessionId,
        command: 'start',
      });
    }
  });

  // Handle voice input stop request from overlay
  ipcMain.on('avatar-overlay:stop-voice', _event => {
    let senderSessionId: string | null = null;
    for (const [sid, ws] of state.windows) {
      if (!ws.window.isDestroyed() && ws.window.webContents === _event.sender) {
        senderSessionId = sid;
        break;
      }
    }

    if (!mainWindow.isDestroyed() && senderSessionId) {
      mainWindow.webContents.send('avatar-overlay:voice-command', {
        sessionId: senderSessionId,
        command: 'stop',
      });
    }
  });

  // Handle toggle fullscreen (minimize overlay back to in-app dialog)
  ipcMain.handle('avatar-overlay:toggle-fullscreen', async _event => {
    // Find which window sent this
    for (const [sid, ws] of state.windows) {
      if (!ws.window.isDestroyed() && ws.window.webContents === _event.sender) {
        await disableAvatarOverlay(mainWindow, sid);
        return true;
      }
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
      // Find which window sent this
      let senderSessionId: string | null = null;
      for (const [sid, ws] of state.windows) {
        if (!ws.window.isDestroyed() && ws.window.webContents === _event.sender) {
          senderSessionId = sid;
          break;
        }
      }

      if (!mainWindow.isDestroyed() && senderSessionId) {
        mainWindow.webContents.send('avatar-overlay:tool-action', {
          sessionId: senderSessionId,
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
      // Find which window sent this
      let senderSessionId: string | null = null;
      for (const [sid, ws] of state.windows) {
        if (!ws.window.isDestroyed() && ws.window.webContents === _event.sender) {
          senderSessionId = sid;
          break;
        }
      }

      if (!mainWindow.isDestroyed() && senderSessionId) {
        mainWindow.webContents.send('avatar-overlay:tool-action', {
          sessionId: senderSessionId,
          action: 'reject',
          toolExecutionId,
          reason,
          targetSessionId,
        });
      }
    }
  );

  // Forward session events from main window to overlay
  ipcMain.on(
    'avatar-mode:forward-event',
    (
      _event,
      { sessionId, eventType, payload }: { sessionId: string; eventType: string; payload: unknown }
    ) => {
      forwardSessionEventToOverlay(sessionId, eventType, payload);
    }
  );

  console.log('[AvatarOverlay] IPC handlers registered (multi-window support)');
}
