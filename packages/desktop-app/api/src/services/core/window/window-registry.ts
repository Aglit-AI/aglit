/**
 * Window Registry
 *
 * Tracks window sessions and provides desktop capture targets.
 * Uses the window management service for window enumeration.
 */

import { singleton } from 'tsyringe';
import {
  EnumeratedWindow,
  enumerateWindows,
  DesktopCaptureTarget,
} from './window-management-service';

type BrowserType = 'chrome' | 'safari' | 'firefox' | 'edge' | 'arc' | 'brave';

const BROWSER_BUNDLE_IDS: Record<BrowserType, string> = {
  chrome: 'com.google.Chrome',
  safari: 'com.apple.Safari',
  firefox: 'org.mozilla.firefox',
  edge: 'com.microsoft.edgemac',
  arc: 'company.thebrowser.Browser',
  brave: 'com.brave.Browser',
};

const BROWSER_APP_NAMES: Record<BrowserType, string> = {
  chrome: 'Google Chrome',
  safari: 'Safari',
  firefox: 'Firefox',
  edge: 'Microsoft Edge',
  arc: 'Arc',
  brave: 'Brave Browser',
};

function getBrowserBundleId(browserType: BrowserType): string {
  return BROWSER_BUNDLE_IDS[browserType] || BROWSER_BUNDLE_IDS.chrome;
}

function getBrowserAppName(browserType: BrowserType): string {
  return BROWSER_APP_NAMES[browserType] || BROWSER_APP_NAMES.chrome;
}

interface WindowBinding {
  sessionId: string;
  browserType: BrowserType;
  bundleId: string;
  appName: string;
  windowId?: string;
  lastResolvedAt?: number;
  lastKnownTitle?: string;
}

/**
 * WindowRegistry - Tracks browser windows and provides desktop capture targets.
 *
 * Uses the OS window ID (CGWindowNumber on macOS) as the canonical identifier
 * that other subsystems (desktop capturer, JXA, etc.) can derive handles from.
 */
@singleton()
export class WindowRegistry {
  private bindings = new Map<string, WindowBinding>();

  registerSession(sessionId: string, browserType: BrowserType | string): void {
    if (!sessionId) {
      return;
    }
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return;
    }
    const type = browserType as BrowserType;
    const binding: WindowBinding = {
      sessionId: normalizedSessionId,
      browserType: type,
      bundleId: getBrowserBundleId(type),
      appName: getBrowserAppName(type),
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

    if (!needsRefresh && binding.windowId) {
      return {
        appId: binding.bundleId,
        appName: binding.appName,
        windowId: binding.windowId,
        windowName: binding.lastKnownTitle || binding.appName,
      };
    }

    const refreshedWindow = await this.refreshBinding(binding);
    if (!refreshedWindow || !binding.windowId) {
      return null;
    }

    return {
      appId: binding.bundleId,
      appName: binding.appName,
      windowId: binding.windowId,
      windowName: refreshedWindow.title || binding.appName,
      bounds: refreshedWindow.bounds,
      isFrontmost: refreshedWindow.isFrontmost,
    };
  }

  private async refreshBinding(binding: WindowBinding): Promise<EnumeratedWindow | null> {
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
      console.warn('[WindowRegistry] Failed to enumerate windows:', error);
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
