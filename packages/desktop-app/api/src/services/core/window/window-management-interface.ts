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

import { WindowIdentity, WindowIdentityWithBounds } from '@aglit-ai/types';

// Re-export shared types for convenience
export type { WindowIdentity, WindowIdentityWithBounds } from '@aglit-ai/types';

/**
 * Represents an enumerated window from the OS.
 * This is the raw result from platform-specific enumeration (JXA, PowerShell, wmctrl).
 * Use toWindowIdentity() to convert to the shared WindowIdentity type.
 */
export interface EnumeratedWindow {
  /** Unique window identifier (macOS: CGWindowNumber, Windows: HWND, Linux: wmctrl ID) */
  id: string;
  /** Window title */
  title: string;
  /** Application name */
  appName: string;
  /** Bundle identifier (macOS) or executable path (Windows) */
  appId: string;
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
  /**
   * Window layer level on macOS (kCGWindowLayer).
   * - 0: Normal windows (kCGNormalWindowLevel)
   * - 3: Floating windows (kCGFloatingWindowLevel)
   * - 8: Modal panels (kCGModalPanelWindowLevel)
   * - 19: Utility windows (kCGUtilityWindowLevel)
   * - 101+: Popup menus, tooltips, etc.
   * Higher values indicate utility/popup windows that should be deprioritized.
   */
  windowLayer?: number;
  /** Window alpha/transparency (0.0 to 1.0). Invisible windows have alpha 0. */
  windowAlpha?: number;
}

/**
 * Convert an EnumeratedWindow to WindowIdentityWithBounds.
 *
 * - appId = macOS bundle ID (e.g., "com.apple.finder")
 * - windowId = CGWindowNumber-based ID (e.g., "window:1234:0")
 */
export function toWindowIdentity(
  window: EnumeratedWindow,
  appIcon?: string | null
): WindowIdentityWithBounds {
  return {
    // appId is the actual macOS bundle ID, empty string if not available
    appId: window.appId || '',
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
  appId?: string;
  /** Filter by application name (partial match) */
  appName?: string;
  /** Include off-screen windows (minimized, other spaces). Default: false (on-screen only) */
  includeOffScreen?: boolean;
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
  appId: string;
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
   * @param options.includeOffScreen - Include off-screen/minimized windows in lookup
   */
  getWindowById(
    windowId: string | number,
    options?: { includeOffScreen?: boolean }
  ): Promise<EnumeratedWindow | null>;

  /**
   * Get detailed identity information for a window
   * @param options.includeOffScreen - Include off-screen/minimized windows in lookup
   */
  getWindowIdentity(
    windowId: string | number,
    options?: { includeOffScreen?: boolean }
  ): Promise<WindowIdentity | null>;

  /**
   * List all running applications with their windows
   */
  listRunningApplications(): Promise<RunningApplicationInfo[]>;

  /**
   * Get base64-encoded app icon for a bundle ID
   */
  getAppIconBase64(appId: string): Promise<string | null>;

  /**
   * Preload app icons for multiple bundle IDs
   */
  preloadAppIcons(bundleIds: string[]): Promise<void>;

  /**
   * Get cached app icon (synchronous, returns undefined if not cached)
   */
  getCachedAppIcon(appId: string): string | null | undefined;

  /**
   * Clear the app icon cache
   */
  clearAppIconCache(): void;
}
