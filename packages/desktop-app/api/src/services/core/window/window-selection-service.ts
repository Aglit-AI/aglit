import { inject, singleton } from 'tsyringe';

import type { DesktopCaptureTarget, EnumeratedWindow } from './window-management-interface';
import { WindowManagementService } from './window-management-service';

interface ResolveCaptureTargetParams {
  bundleId: string;
  appName: string;
  candidateWindowIds?: Array<string | number | null | undefined>;
  forceRefresh?: boolean;
}

@singleton()
export class WindowSelectionService {
  constructor(
    @inject(WindowManagementService)
    private readonly windowManager: WindowManagementService
  ) {}

  /**
   * Resolve the most appropriate window to capture for a browser/app session.
   * Attempts preferred IDs first, then falls back to enumerating visible windows
   * for the bundle ID.
   */
  async resolveCaptureTarget(
    params: ResolveCaptureTargetParams
  ): Promise<DesktopCaptureTarget | null> {
    const { bundleId, appName, candidateWindowIds = [], forceRefresh = false } = params;

    for (const candidate of this.expandWindowIdentifiers(candidateWindowIds)) {
      if (!candidate) {
        continue;
      }
      try {
        const info = await this.windowManager.getWindowById(candidate);
        if (info) {
          return this.toCaptureTarget(info, bundleId, appName);
        }
        if (!forceRefresh) {
          // If we're not forcing a refresh and the lookup failed, avoid pounding the
          // API by skipping repeated queries for the same stale ID.
          continue;
        }
      } catch {
        // Ignore lookup errors and continue to next candidate
      }
    }

    try {
      const windows = await this.windowManager.enumerateWindows({ bundleId });
      if (!windows.length) {
        return null;
      }
      const preferred = this.pickBestWindow(
        windows,
        this.expandWindowIdentifiers(candidateWindowIds)
      );
      if (!preferred) {
        return null;
      }
      return this.toCaptureTarget(preferred, bundleId, appName);
    } catch (error) {
      console.warn('[WindowSelectionService] Failed to enumerate windows:', error);
      return null;
    }
  }

  private expandWindowIdentifiers(values: Array<string | number | null | undefined>): string[] {
    const identifiers = new Set<string>();
    for (const value of values) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        const numeric = String(Math.trunc(value));
        identifiers.add(numeric);
        identifiers.add(`window:${numeric}:0`);
        continue;
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
          continue;
        }
        identifiers.add(trimmed);
        const match = trimmed.match(/window:(\d+)/i);
        if (match) {
          identifiers.add(match[1]);
        } else if (/^\d+$/.test(trimmed)) {
          identifiers.add(`window:${trimmed}:0`);
        }
      }
    }
    return Array.from(identifiers);
  }

  private pickBestWindow(
    windows: EnumeratedWindow[],
    preferredIds: string[]
  ): EnumeratedWindow | null {
    if (preferredIds.length) {
      const preferred = windows.find(window => preferredIds.includes(String(window.id)));
      if (preferred) {
        return preferred;
      }
    }

    const frontmost = windows.find(window => window.isFrontmost);
    if (frontmost) {
      return frontmost;
    }

    return windows[0] ?? null;
  }

  private toCaptureTarget(
    windowInfo: EnumeratedWindow,
    fallbackBundleId: string,
    fallbackAppName: string
  ): DesktopCaptureTarget {
    const appId = windowInfo.bundleId || fallbackBundleId;
    const appName = windowInfo.appName || fallbackAppName;
    return {
      appId,
      appName,
      windowId: windowInfo.id,
      windowName: windowInfo.title || appName,
      bounds: windowInfo.bounds,
      isFrontmost: windowInfo.isFrontmost,
    };
  }
}
