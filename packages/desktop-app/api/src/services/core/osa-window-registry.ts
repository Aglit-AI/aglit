import { singleton } from 'tsyringe';
import {
  EnumeratedWindow,
  enumerateWindows,
} from './window-enumerator';
import {
  OSABrowserType,
  getBrowserAppName,
  getBrowserBundleId,
} from './osa-browser-commands';

interface WindowBinding {
  sessionId: string;
  browserType: OSABrowserType;
  bundleId: string;
  appName: string;
  titleHint?: string;
  windowId?: string;
  lastResolvedAt?: number;
}

interface ResolveOptions {
  titleHint?: string | null;
  forceRefresh?: boolean;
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

  registerSession(sessionId: string, browserType: OSABrowserType, titleHint?: string | null): void {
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
      titleHint: titleHint ?? undefined,
    };
    this.bindings.set(normalizedSessionId, binding);
  }

  updateTitleHint(sessionId: string, title?: string | null): void {
    const binding = this.bindings.get(sessionId);
    if (binding && title) {
      binding.titleHint = title;
    }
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
  }

  async getDesktopCaptureTarget(
    sessionId: string,
    options?: ResolveOptions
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
        title: binding.titleHint,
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
    options?: ResolveOptions
  ): Promise<EnumeratedWindow | null> {
    try {
      const windows = await enumerateWindows({ bundleId: binding.bundleId });
      if (!windows || windows.length === 0) {
        return null;
      }

      const titleHints: string[] = [];
      if (options?.titleHint) {
        titleHints.push(options.titleHint);
      }
      if (binding.titleHint) {
        titleHints.push(binding.titleHint);
      }

      const matchedWindow = this.pickBestWindow(windows, titleHints);
      if (!matchedWindow) {
        return null;
      }

      binding.windowId = matchedWindow.id;
      binding.lastResolvedAt = Date.now();
      if (matchedWindow.title) {
        binding.titleHint = matchedWindow.title;
      }
      return matchedWindow;
    } catch (error) {
      console.warn('[OsaWindowRegistry] Failed to enumerate windows:', error);
      return null;
    }
  }

  private pickBestWindow(
    windows: EnumeratedWindow[],
    titleHints: string[]
  ): EnumeratedWindow | undefined {
    if (titleHints.length > 0) {
      for (const hint of titleHints) {
        if (!hint) continue;
        const lowerHint = hint.toLowerCase();
        const match = windows.find(window => window.title?.toLowerCase().includes(lowerHint));
        if (match) {
          return match;
        }
      }
    }

    const frontmost = windows.find(window => window.isFrontmost);
    if (frontmost) {
      return frontmost;
    }

    return windows[0];
  }

}
