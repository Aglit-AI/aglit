/**
 * Window Management Service
 *
 * Provides platform-agnostic window enumeration and management.
 * Uses platform-specific implementations for macOS, Windows, and Linux.
 */

import { singleton } from 'tsyringe';

// Re-export interface types
export type {
  IWindowManagementService,
  EnumeratedWindow,
  WindowFilter,
  WindowIdentity,
  RunningApplicationInfo,
  DesktopCaptureTarget,
  ApplicationWindowInfo,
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
  MacWindowManagementService,
  clearAppIconCache as macClearAppIconCache,
  enumerateWindows as macEnumerateWindows,
  getAppIconBase64 as macGetAppIconBase64,
  getCachedAppIcon as macCachedAppIcon,
  getWindowById as macGetWindowById,
  getWindowIdentity as macGetWindowIdentity,
  listRunningApplications as macListRunningApplications,
  preloadAppIcons as macPreloadAppIcons,
  preloadWindowEnumeration as macPreloadWindowEnumeration,
} from './mac-window-management-service';
import {
  Win32WindowManagementService,
  clearAppIconCache as win32ClearAppIconCache,
  enumerateWindows as win32EnumerateWindows,
  getAppIconBase64 as win32GetAppIconBase64,
  getCachedAppIcon as win32CachedAppIcon,
  getWindowById as win32GetWindowById,
  getWindowIdentity as win32GetWindowIdentity,
  listRunningApplications as win32ListRunningApplications,
  preloadAppIcons as win32PreloadAppIcons,
  preloadWindowEnumeration as win32PreloadWindowEnumeration,
} from './win32-window-management-service';
import {
  LinuxWindowManagementService,
  clearAppIconCache as linuxClearAppIconCache,
  enumerateWindows as linuxEnumerateWindows,
  getAppIconBase64 as linuxGetAppIconBase64,
  getCachedAppIcon as linuxCachedAppIcon,
  getWindowById as linuxGetWindowById,
  getWindowIdentity as linuxGetWindowIdentity,
  listRunningApplications as linuxListRunningApplications,
  preloadAppIcons as linuxPreloadAppIcons,
  preloadWindowEnumeration as linuxPreloadWindowEnumeration,
} from './linux-window-management-service';

const platformFunctions = (() => {
  switch (process.platform) {
    case 'win32':
      return {
        enumerateWindows: win32EnumerateWindows,
        getWindowById: win32GetWindowById,
        getWindowIdentity: win32GetWindowIdentity,
        listRunningApplications: win32ListRunningApplications,
        getAppIconBase64: win32GetAppIconBase64,
        preloadAppIcons: win32PreloadAppIcons,
        getCachedAppIcon: win32CachedAppIcon,
        clearAppIconCache: win32ClearAppIconCache,
        preloadWindowEnumeration: win32PreloadWindowEnumeration,
      };
    case 'linux':
      return {
        enumerateWindows: linuxEnumerateWindows,
        getWindowById: linuxGetWindowById,
        getWindowIdentity: linuxGetWindowIdentity,
        listRunningApplications: linuxListRunningApplications,
        getAppIconBase64: linuxGetAppIconBase64,
        preloadAppIcons: linuxPreloadAppIcons,
        getCachedAppIcon: linuxCachedAppIcon,
        clearAppIconCache: linuxClearAppIconCache,
        preloadWindowEnumeration: linuxPreloadWindowEnumeration,
      };
    default:
      return {
        enumerateWindows: macEnumerateWindows,
        getWindowById: macGetWindowById,
        getWindowIdentity: macGetWindowIdentity,
        listRunningApplications: macListRunningApplications,
        getAppIconBase64: macGetAppIconBase64,
        preloadAppIcons: macPreloadAppIcons,
        getCachedAppIcon: macCachedAppIcon,
        clearAppIconCache: macClearAppIconCache,
        preloadWindowEnumeration: macPreloadWindowEnumeration,
      };
  }
})();

const createPlatformService = (): IWindowManagementService => {
  switch (process.platform) {
    case 'win32':
      return new Win32WindowManagementService();
    case 'linux':
      return new LinuxWindowManagementService();
    default:
      return new MacWindowManagementService();
  }
};
/**
 * WindowManagementService - Platform-agnostic window management
 *
 * Delegates to platform-specific implementations:
 * - macOS: MacWindowManagementService (JXA/CGWindowList)
 * - Windows: Win32WindowManagementService (PowerShell)
 * - Linux: LinuxWindowManagementService (wmctrl)
 */
@singleton()
export class WindowManagementService implements IWindowManagementService {
  private impl: IWindowManagementService;

  constructor() {
    this.impl = createPlatformService();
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
// These delegate to the platform implementation directly
// =============================================================================

/**
 * Enumerate all visible windows, optionally filtered
 */
export async function enumerateWindows(filter?: WindowFilter): Promise<EnumeratedWindow[]> {
  return platformFunctions.enumerateWindows(filter);
}

/**
 * Get a specific window by ID
 */
export async function getWindowById(
  windowId: string | number,
  options?: { includeOffScreen?: boolean }
): Promise<EnumeratedWindow | null> {
  return platformFunctions.getWindowById(windowId, options);
}

/**
 * Get detailed identity information for a window
 */
export async function getWindowIdentity(
  windowId: string | number,
  options?: { includeOffScreen?: boolean }
): Promise<WindowIdentity | null> {
  return platformFunctions.getWindowIdentity(windowId, options);
}

/**
 * List all running applications with their windows
 */
export async function listRunningApplications(): Promise<RunningApplicationInfo[]> {
  return platformFunctions.listRunningApplications();
}

/**
 * Get base64-encoded app icon for a bundle ID
 */
export async function getAppIconBase64(appId: string): Promise<string | null> {
  return platformFunctions.getAppIconBase64(appId);
}

/**
 * Preload app icons for multiple bundle IDs
 */
export async function preloadAppIcons(bundleIds: string[]): Promise<void> {
  return platformFunctions.preloadAppIcons(bundleIds);
}

/**
 * Get cached app icon (synchronous, returns undefined if not cached)
 */
export function getCachedAppIcon(appId: string): string | null | undefined {
  return platformFunctions.getCachedAppIcon(appId);
}

/**
 * Clear the app icon cache
 */
export function clearAppIconCache(): void {
  platformFunctions.clearAppIconCache();
}

/**
 * Preload window enumeration caches for faster first access.
 */
export async function preloadWindowEnumeration(): Promise<void> {
  await platformFunctions.preloadWindowEnumeration();
}
