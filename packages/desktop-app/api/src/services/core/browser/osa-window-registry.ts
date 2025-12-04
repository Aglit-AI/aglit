import { singleton } from 'tsyringe';
import {
  EnumeratedWindow,
  enumerateWindows,
} from './window-management-service';
import {
  OSABrowserType,
  getBrowserAppName,
  getBrowserBundleId,
} from './desktop-automation-browser-provider';

interface WindowBinding {
  sessionId: string;
  browserType: OSABrowserType;
  bundleId: string;
  appName: string;
  windowId?: string;
  lastResolvedAt?: number;
  lastKnownTitle?: string;
}

export interface DesktopCaptureTarget {
  id: string;
  bundleId: string;
  appName: string;
  title?: string;
  bounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  isFrontmost?: boolean;
}

/**
 * Tracks browser windows and provides a single, canonical identifier (CGWindowID)
 * that other subsystems (desktop capturer, AppleScript, etc.) can derive handles from.
 */
@singleton()
export class OsaWindowRegistry {
  private bindings = new Map<string, WindowBinding>();

  registerSession(sessionId: string, browserType: OSABrowserType): void {
    if (!sessionId) {
      return;
    }
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return;
    }
    const binding: WindowBinding = {
      sessionId: normalizedSessionId,
      browserType,
      bundleId: getBrowserBundleId(browserType),
      appName: getBrowserAppName(browserType),
    };
    this.bindings.set(normalizedSessionId, binding);
  }

  clearSession(sessionId: string): void {
    this.bindings.delete(sessionId);
  }

  invalidate(sessionId: string): void {
    const binding = this.bindings.get(sessionId);
    if (!binding) {
      return;
    }
    binding.windowId = undefined;
    binding.lastResolvedAt = undefined;
    binding.lastKnownTitle = undefined;
  }

  async getDesktopCaptureTarget(
    sessionId: string,
    options?: { forceRefresh?: boolean }
  ): Promise<DesktopCaptureTarget | null> {
    const binding = this.bindings.get(sessionId);
    if (!binding) {
      return null;
    }

    const needsRefresh = options?.forceRefresh || !binding.windowId;

    if (!needsRefresh) {
      return {
        id: binding.windowId!,
        bundleId: binding.bundleId,
        appName: binding.appName,
        title: binding.lastKnownTitle,
      };
    }

    const refreshedWindow = await this.refreshBinding(binding, options);
    if (!refreshedWindow || !binding.windowId) {
      return null;
    }

    return {
      id: binding.windowId,
      bundleId: binding.bundleId,
      appName: binding.appName,
      title: refreshedWindow.title,
      bounds: refreshedWindow.bounds,
      isFrontmost: refreshedWindow.isFrontmost,
    };
  }

  private async refreshBinding(
    binding: WindowBinding,
    _options?: { forceRefresh?: boolean }
  ): Promise<EnumeratedWindow | null> {
    try {
      const windows = await enumerateWindows({ bundleId: binding.bundleId });
      if (!windows || windows.length === 0) {
        return null;
      }

      const matchedWindow = this.pickBestWindow(windows, binding.windowId);
      if (!matchedWindow) {
        return null;
      }

      binding.windowId = matchedWindow.id;
      binding.lastResolvedAt = Date.now();
      binding.lastKnownTitle = matchedWindow.title;
      return matchedWindow;
    } catch (error) {
      console.warn('[OsaWindowRegistry] Failed to enumerate windows:', error);
      return null;
    }
  }

  private pickBestWindow(
    windows: EnumeratedWindow[],
    preferredWindowId?: string
  ): EnumeratedWindow | undefined {
    if (preferredWindowId) {
      const exactMatch = windows.find(window => String(window.id) === preferredWindowId);
      if (exactMatch) {
        return exactMatch;
      }
    }

    const frontmost = windows.find(window => window.isFrontmost);
    if (frontmost) {
      return frontmost;
    }

    return windows[0];
  }

}
