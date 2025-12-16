import { inject, singleton } from 'tsyringe';

import type { DesktopCaptureTarget, EnumeratedWindow } from './window-management-interface';
import { WindowManagementService } from './window-management-service';

interface ResolveCaptureTargetParams {
  appId: string;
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
    const { appId, appName, candidateWindowIds = [], forceRefresh = false } = params;

    for (const candidate of this.expandWindowIdentifiers(candidateWindowIds)) {
      if (!candidate) {
        continue;
      }
      try {
        const info = await this.windowManager.getWindowById(candidate);
        if (info) {
          return this.toCaptureTarget(info, appId, appName);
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
      const windows = await this.windowManager.enumerateWindows({ appId });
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
      return this.toCaptureTarget(preferred, appId, appName);
    } catch (error) {
      console.warn('[WindowSelectionService] Failed to enumerate windows:', error);
      return null;
    }
  }

  private expandWindowIdentifiers(values: Array<string | number | null | undefined>): string[] {
    const identifiers = new Set<string>();
    for (const value of values) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        identifiers.add(String(Math.trunc(value)));
        continue;
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) continue;
        // Window ID is just the CGWindowNumber as string
        if (/^\d+$/.test(trimmed)) {
          identifiers.add(trimmed);
        }
      }
    }
    return Array.from(identifiers);
  }

  /**
   * Calculate window area for comparison.
   * Returns 0 for windows without valid bounds.
   */
  private getWindowArea(window: EnumeratedWindow): number {
    const bounds = window.bounds;
    if (!bounds) return 0;
    const width = bounds.width ?? 0;
    const height = bounds.height ?? 0;
    return width * height;
  }

  /**
   * Pick the best window from a list of candidates.
   * When multiple windows match the same criteria (e.g., all frontmost),
   * we pick the largest one to avoid capturing small UI elements like
   * autocomplete dropdowns, tooltips, or floating bars.
   */
  private pickBestWindow(
    windows: EnumeratedWindow[],
    preferredIds: string[]
  ): EnumeratedWindow | null {
    // First try preferred IDs - pick the largest if multiple match
    if (preferredIds.length) {
      const preferredWindows = windows.filter(window =>
        preferredIds.includes(String(window.id))
      );
      if (preferredWindows.length === 1) {
        return preferredWindows[0];
      }
      if (preferredWindows.length > 1) {
        // Multiple matches - pick the largest
        return preferredWindows.reduce((best, current) =>
          this.getWindowArea(current) > this.getWindowArea(best) ? current : best
        );
      }
    }

    // Find frontmost windows - pick the largest if multiple
    const frontmostWindows = windows.filter(window => window.isFrontmost);
    if (frontmostWindows.length === 1) {
      return frontmostWindows[0];
    }
    if (frontmostWindows.length > 1) {
      // Multiple frontmost windows (same app) - pick the largest
      // This avoids selecting small dropdowns, tooltips, or floating UI
      return frontmostWindows.reduce((best, current) =>
        this.getWindowArea(current) > this.getWindowArea(best) ? current : best
      );
    }

    // Fallback: pick the largest window overall
    if (windows.length === 0) {
      return null;
    }
    return windows.reduce((best, current) =>
      this.getWindowArea(current) > this.getWindowArea(best) ? current : best
    );
  }

  private toCaptureTarget(
    windowInfo: EnumeratedWindow,
    fallbackBundleId: string,
    fallbackAppName: string
  ): DesktopCaptureTarget {
    const appId = windowInfo.appId || fallbackBundleId;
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
