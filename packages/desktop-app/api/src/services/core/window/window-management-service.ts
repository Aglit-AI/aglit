/**
 * Window Management Service
 *
 * Provides platform-agnostic window enumeration and management.
 * Currently uses JXA (JavaScript for Automation) implementation on macOS.
 *
 * Future: Could add Windows (PowerShell) and Linux (wmctrl) implementations.
 */

import { singleton } from 'tsyringe';

// Re-export interface types
export {
  IWindowManagementService,
  EnumeratedWindow,
  WindowFilter,
  WindowIdentity,
  ApplicationWindowInfo,
  RunningApplicationInfo,
  DesktopCaptureTarget,
} from './window-management-interface';
import type {
  IWindowManagementService,
  EnumeratedWindow,
  WindowFilter,
  WindowIdentity,
  RunningApplicationInfo,
  DesktopCaptureTarget,
} from './window-management-interface';
import {
  JxaWindowManagementService,
  // Import standalone functions for backwards compatibility
  enumerateWindows as jxaEnumerateWindows,
  getWindowById as jxaGetWindowById,
  getWindowIdentity as jxaGetWindowIdentity,
  listRunningApplications as jxaListRunningApplications,
  getAppIconBase64 as jxaGetAppIconBase64,
  preloadAppIcons as jxaPreloadAppIcons,
  getCachedAppIcon as jxaCachedAppIcon,
  clearAppIconCache as jxaClearAppIconCache,
} from './jxa-window-management-service';
/**
 * WindowManagementService - Platform-agnostic window management
 *
 * Delegates to platform-specific implementations:
 * - macOS: JxaWindowManagementService (JXA/CGWindowList)
 * - Windows: (future) PowerShell-based implementation
 * - Linux: (future) wmctrl-based implementation
 */
@singleton()
export class WindowManagementService implements IWindowManagementService {
  private impl: IWindowManagementService;

  constructor() {
    // Currently only JXA implementation exists
    // Future: Select implementation based on platform
    this.impl = new JxaWindowManagementService();
  }

  async enumerateWindows(filter?: WindowFilter): Promise<EnumeratedWindow[]> {
    return this.impl.enumerateWindows(filter);
  }

  async getWindowById(
    windowId: string | number,
    options?: { includeOffScreen?: boolean }
  ): Promise<EnumeratedWindow | null> {
    return this.impl.getWindowById(windowId, options);
  }

  /**
   * Resolve a window by ID, optionally falling back to appId enumeration if direct lookup fails.
   *
   * @param windowId - The window ID to look up (optional)
   * @param appId - If provided, may fall back to enumerating windows by appId when direct lookup fails
   * @param options - Resolution options
   * @param options.strict - If true, only return the exact window by ID, never fall back to
   *                         frontmost/any window. Use this for streaming to prevent capturing
   *                         the wrong window.
   */
  async resolveWindow(
    windowId: string | number | undefined,
    appId?: string,
    options?: { strict?: boolean }
  ): Promise<EnumeratedWindow | null> {
    const strict = options?.strict ?? false;

    // Try direct lookup first
    if (windowId !== undefined && windowId !== null) {
      const direct = await this.impl.getWindowById(windowId);
      if (direct) {
        return direct;
      }
    }

    // In strict mode, don't fall back to other windows - this prevents capturing the wrong window
    if (strict) {
      console.warn(
        `[WindowManagementService] Strict mode: window ${windowId} not found, not falling back`
      );
      return null;
    }

    // Fall back to enumerating windows by appId if provided
    if (!appId) {
      return null;
    }

    const windows = await this.impl.enumerateWindows({ appId });
    if (!windows.length) {
      return null;
    }

    // Prefer frontmost window
    const frontmost = windows.find(w => w.isFrontmost);
    if (frontmost) {
      return frontmost;
    }

    // Fall back to first on-screen window
    const onScreen = windows.find(w => w.isOnScreen);
    return onScreen ?? windows[0] ?? null;
  }

  async getWindowIdentity(
    windowId: string | number,
    options?: { includeOffScreen?: boolean }
  ): Promise<WindowIdentity | null> {
    return this.impl.getWindowIdentity(windowId, options);
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[]> {
    return this.impl.listRunningApplications();
  }

  async getAppIconBase64(appId: string): Promise<string | null> {
    return this.impl.getAppIconBase64(appId);
  }

  async preloadAppIcons(bundleIds: string[]): Promise<void> {
    return this.impl.preloadAppIcons(bundleIds);
  }

  getCachedAppIcon(appId: string): string | null | undefined {
    return this.impl.getCachedAppIcon(appId);
  }

  clearAppIconCache(): void {
    this.impl.clearAppIconCache();
  }
}

// =============================================================================
// Standalone function exports for backwards compatibility
// These delegate to the JXA implementation directly
// =============================================================================

/**
 * Enumerate all visible windows, optionally filtered
 */
export async function enumerateWindows(filter?: WindowFilter): Promise<EnumeratedWindow[]> {
  return jxaEnumerateWindows(filter);
}

/**
 * Get a specific window by ID
 */
export async function getWindowById(
  windowId: string | number,
  options?: { includeOffScreen?: boolean }
): Promise<EnumeratedWindow | null> {
  return jxaGetWindowById(windowId, options);
}

/**
 * Get detailed identity information for a window
 */
export async function getWindowIdentity(
  windowId: string | number,
  options?: { includeOffScreen?: boolean }
): Promise<WindowIdentity | null> {
  return jxaGetWindowIdentity(windowId, options);
}

/**
 * List all running applications with their windows
 */
export async function listRunningApplications(): Promise<RunningApplicationInfo[]> {
  return jxaListRunningApplications();
}

/**
 * Get base64-encoded app icon for a bundle ID
 */
export async function getAppIconBase64(appId: string): Promise<string | null> {
  return jxaGetAppIconBase64(appId);
}

/**
 * Preload app icons for multiple bundle IDs
 */
export async function preloadAppIcons(bundleIds: string[]): Promise<void> {
  return jxaPreloadAppIcons(bundleIds);
}

/**
 * Get cached app icon (synchronous, returns undefined if not cached)
 */
export function getCachedAppIcon(appId: string): string | null | undefined {
  return jxaCachedAppIcon(appId);
}

/**
 * Clear the app icon cache
 */
export function clearAppIconCache(): void {
  jxaClearAppIconCache();
}
