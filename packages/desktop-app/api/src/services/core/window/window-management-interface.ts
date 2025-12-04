/**
 * IWindowManagementService - Interface for window enumeration and management
 *
 * This interface abstracts platform-specific window management implementations:
 * - JXA (JavaScript for Automation) on macOS
 * - PowerShell on Windows
 * - wmctrl on Linux
 *
 * The window management service provides:
 * - Window enumeration with filtering
 * - Window identity resolution (app info, icons)
 * - Running application listing
 *
 * IMPORTANT: Window identity types (WindowIdentity, WindowIdentityWithBounds)
 * are defined in @aglit-ai/types/live-stream-types to ensure consistency
 * between window management and live streaming.
 */

import {
  WindowIdentity,
  WindowIdentityWithBounds,
} from '@aglit-ai/types';

// Re-export shared types for convenience
export type { WindowIdentity, WindowIdentityWithBounds } from '@aglit-ai/types';

/**
 * Represents an enumerated window from the OS.
 * This is the raw result from platform-specific enumeration (JXA, PowerShell, wmctrl).
 * Use toWindowIdentity() to convert to the shared WindowIdentity type.
 */
export interface EnumeratedWindow {
  /** Unique window identifier (format: "window:{cgWindowNumber}:0" on macOS) */
  id: string;
  /** Window title */
  title: string;
  /** Application name */
  appName: string;
  /** Bundle identifier (macOS) or executable path (Windows) */
  bundleId: string;
  /** Owner/process name */
  ownerName: string;
  /** Process ID */
  pid?: number;
  /** Whether the window is currently visible on screen */
  isOnScreen: boolean;
  /** Whether this window belongs to the frontmost application */
  isFrontmost?: boolean;
  /** Window bounds/geometry */
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** CGWindowNumber on macOS */
  windowNumber?: number;
}

/**
 * Convert an EnumeratedWindow to WindowIdentityWithBounds.
 *
 * - appId = macOS bundle ID (e.g., "com.apple.finder")
 * - windowId = CGWindowNumber-based ID (e.g., "window:1234:0")
 */
export function toWindowIdentity(window: EnumeratedWindow, appIcon?: string | null): WindowIdentityWithBounds {
  return {
    // appId is the actual macOS bundle ID, empty string if not available
    appId: window.bundleId || '',
    // appName comes from kCGWindowOwnerName in JXA
    appName: window.appName,
    // windowId is the CGWindowNumber-based identifier
    windowId: window.id,
    windowName: window.title || window.appName,
    appIcon: appIcon ?? null,
    bounds: window.bounds,
    isFrontmost: window.isFrontmost,
    pid: window.pid,
    windowNumber: window.windowNumber,
  };
}

/**
 * Filter criteria for window enumeration
 */
export interface WindowFilter {
  /** Filter by bundle ID (partial match) */
  bundleId?: string;
  /** Filter by application name (partial match) */
  appName?: string;
}

/**
 * Information about a specific application window (for running app listings)
 */
export interface ApplicationWindowInfo {
  /** Window ID */
  id: string;
  /** Window title */
  title: string;
  /** Window bounds */
  bounds?: EnumeratedWindow['bounds'];
  /** Whether this is the frontmost window */
  isFrontmost: boolean;
  /** CGWindowNumber on macOS */
  windowNumber?: number;
}

/**
 * Information about a running application
 */
export interface RunningApplicationInfo {
  /** Application display name */
  name: string;
  /** Bundle identifier */
  bundleId: string;
  /** Whether this is the frontmost application */
  frontmost: boolean;
  /** List of windows belonging to this application */
  windows: ApplicationWindowInfo[];
  /** Base64-encoded app icon (data URI) */
  icon?: string | null;
}

/**
 * Target for desktop capture operations.
 * Extends WindowIdentity with capture-specific fields.
 */
export interface DesktopCaptureTarget extends WindowIdentity {
  /** Window bounds for positioning capture */
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** Whether this is the frontmost window */
  isFrontmost?: boolean;
}

/**
 * IWindowManagementService - Platform-agnostic window management interface
 */
export interface IWindowManagementService {
  /**
   * Enumerate all visible windows, optionally filtered
   */
  enumerateWindows(filter?: WindowFilter): Promise<EnumeratedWindow[]>;

  /**
   * Get a specific window by ID
   */
  getWindowById(windowId: string | number): Promise<EnumeratedWindow | null>;

  /**
   * Get detailed identity information for a window
   */
  getWindowIdentity(windowId: string | number): Promise<WindowIdentity | null>;

  /**
   * List all running applications with their windows
   */
  listRunningApplications(): Promise<RunningApplicationInfo[]>;

  /**
   * Get base64-encoded app icon for a bundle ID
   */
  getAppIconBase64(bundleId: string): Promise<string | null>;

  /**
   * Preload app icons for multiple bundle IDs
   */
  preloadAppIcons(bundleIds: string[]): Promise<void>;

  /**
   * Get cached app icon (synchronous, returns undefined if not cached)
   */
  getCachedAppIcon(bundleId: string): string | null | undefined;

  /**
   * Clear the app icon cache
   */
  clearAppIconCache(): void;
}

/**
 * Window binding for session tracking
 */
export interface WindowBinding {
  sessionId: string;
  browserType: string;
  bundleId: string;
  appName: string;
  windowId?: string;
  lastResolvedAt?: number;
  lastKnownTitle?: string;
}

/**
 * Stream record for window-to-stream mapping
 */
export interface WindowStreamRecord {
  windowId: string;
  streamId: string;
  browserId: string;
  appId?: string;
  appName?: string;
  windowName?: string;
  updatedAt: number;
}

/**
 * IWindowRegistry - Interface for tracking window-session-stream relationships
 */
export interface IWindowRegistry {
  /**
   * Register a session with a browser type
   */
  registerSession(sessionId: string, browserType: string): void;

  /**
   * Clear all data for a session
   */
  clearSession(sessionId: string): void;

  /**
   * Invalidate cached window info for a session (forces refresh on next access)
   */
  invalidate(sessionId: string): void;

  /**
   * Get capture target for a session (resolves window if needed)
   */
  getDesktopCaptureTarget(
    sessionId: string,
    options?: { forceRefresh?: boolean }
  ): Promise<DesktopCaptureTarget | null>;

  /**
   * Register a stream for a window
   */
  registerStream(params: {
    agentId: string;
    sessionId: string;
    browserId: string;
    windowId: string;
    streamId: string;
    appId?: string;
    appName?: string;
    windowName?: string;
  }): Promise<void>;

  /**
   * Get window ID for a browser
   */
  getWindowIdForBrowser(agentId: string, sessionId: string, browserId: string): string | undefined;

  /**
   * Get stream record for a window
   */
  getRecordForWindow(agentId: string, sessionId: string, windowId: string): WindowStreamRecord | null;
}
