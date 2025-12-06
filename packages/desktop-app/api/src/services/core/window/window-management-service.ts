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

  async getWindowById(windowId: string | number): Promise<EnumeratedWindow | null> {
    return this.impl.getWindowById(windowId);
  }

  /**
   * Resolve a window by ID, falling back to bundleId enumeration if direct lookup fails.
   * Useful when the provided windowId may be from a different ID space (e.g., AppleScript
   * window IDs vs CGWindowNumbers).
   *
   * @param windowId - The window ID to look up (optional)
   * @param bundleId - If provided, falls back to enumerating windows by bundleId when direct lookup fails
   */
  async resolveWindow(
    windowId: string | number | undefined,
    bundleId?: string
  ): Promise<EnumeratedWindow | null> {
    // Try direct lookup first
    if (windowId !== undefined && windowId !== null) {
      const direct = await this.impl.getWindowById(windowId);
      if (direct) {
        return direct;
      }
    }

    // Fall back to enumerating windows by bundleId if provided
    if (!bundleId) {
      return null;
    }

    const windows = await this.impl.enumerateWindows({ bundleId });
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

  async getWindowIdentity(windowId: string | number): Promise<WindowIdentity | null> {
    return this.impl.getWindowIdentity(windowId);
  }

  async listRunningApplications(): Promise<RunningApplicationInfo[]> {
    return this.impl.listRunningApplications();
  }

  async getAppIconBase64(bundleId: string): Promise<string | null> {
    return this.impl.getAppIconBase64(bundleId);
  }

  async preloadAppIcons(bundleIds: string[]): Promise<void> {
    return this.impl.preloadAppIcons(bundleIds);
  }

  getCachedAppIcon(bundleId: string): string | null | undefined {
    return this.impl.getCachedAppIcon(bundleId);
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
export async function getWindowById(windowId: string | number): Promise<EnumeratedWindow | null> {
  return jxaGetWindowById(windowId);
}

/**
 * Get detailed identity information for a window
 */
export async function getWindowIdentity(windowId: string | number): Promise<WindowIdentity | null> {
  return jxaGetWindowIdentity(windowId);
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
export async function getAppIconBase64(bundleId: string): Promise<string | null> {
  return jxaGetAppIconBase64(bundleId);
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
export function getCachedAppIcon(bundleId: string): string | null | undefined {
  return jxaCachedAppIcon(bundleId);
}

/**
 * Clear the app icon cache
 */
export function clearAppIconCache(): void {
  jxaClearAppIconCache();
}
