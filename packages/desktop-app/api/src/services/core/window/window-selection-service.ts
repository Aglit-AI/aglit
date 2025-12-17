import { inject, singleton } from 'tsyringe';

import type { DesktopCaptureTarget, EnumeratedWindow } from './window-management-interface';
import { WindowManagementService } from './window-management-service';

interface ResolveCaptureTargetParams {
  appId: string;
  appName: string;
  candidateWindowIds?: Array<string | number | null | undefined>;
  forceRefresh?: boolean;
  /**
   * If true, only return a capture target if one of the candidate window IDs matches.
   * Never fall back to picking any visible window. Use this for streaming to prevent
   * capturing the wrong window.
   */
  strict?: boolean;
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
   * for the bundle ID (unless strict mode is enabled).
   */
  async resolveCaptureTarget(
    params: ResolveCaptureTargetParams
  ): Promise<DesktopCaptureTarget | null> {
    const { appId, appName, candidateWindowIds = [], forceRefresh = false, strict = false } = params;
    const expandedCandidates = this.expandWindowIdentifiers(candidateWindowIds);

    for (const candidate of expandedCandidates) {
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

    // In strict mode, don't fall back to any window - this prevents capturing the wrong window
    if (strict) {
      console.warn(
        `[WindowSelectionService] Strict mode: none of the candidate window IDs matched, not falling back. Candidates: ${expandedCandidates.join(', ')}`
      );
      return null;
    }

    try {
      const windows = await this.windowManager.enumerateWindows({ appId });
      if (!windows.length) {
        return null;
      }
      const preferred = this.pickBestWindow(windows, expandedCandidates);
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

  /** Generic window titles that indicate utility/popup windows */
  private static readonly GENERIC_TITLES = new Set([
    'window',
    'popup',
    'dialog',
    'alert',
    'notification',
    'menu',
    'dropdown',
    'tooltip',
    'panel',
    'untitled',
    '',
  ]);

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
   * Check if a window has a meaningful (non-generic) title.
   */
  private hasMeaningfulTitle(window: EnumeratedWindow): boolean {
    const title = (window.title || '').trim().toLowerCase();
    if (!title) return false;
    if (WindowSelectionService.GENERIC_TITLES.has(title)) return false;
    // Title matching app name exactly is often a utility window
    const appName = (window.appName || '').trim().toLowerCase();
    if (title === appName) return false;
    return true;
  }

  /**
   * Check if a window is a normal window (not a utility/popup).
   * Normal windows have layer 0. Higher layers are utility windows, panels, menus, etc.
   */
  private isNormalWindow(window: EnumeratedWindow): boolean {
    // Layer 0 is kCGNormalWindowLevel - regular windows
    // Higher layers are utility windows, menus, tooltips, etc.
    return (window.windowLayer ?? 0) === 0;
  }

  /**
   * Calculate a quality score for window selection.
   * Higher scores indicate better capture targets.
   *
   * Scoring factors:
   * - Normal window (layer 0): +10,000,000 (strongly prefer normal windows)
   * - Meaningful title: +1,000,000 (prefer windows with real titles)
   * - Frontmost: +100,000 (prefer active windows)
   * - Window area: +area (prefer larger windows)
   */
  private getWindowScore(window: EnumeratedWindow): number {
    let score = 0;

    // Strongly prefer normal windows (layer 0) over utility/popup windows
    if (this.isNormalWindow(window)) {
      score += 10_000_000;
    }

    // Prefer windows with meaningful titles
    if (this.hasMeaningfulTitle(window)) {
      score += 1_000_000;
    }

    // Prefer frontmost windows
    if (window.isFrontmost) {
      score += 100_000;
    }

    // Add area as tiebreaker (larger is better)
    score += this.getWindowArea(window);

    return score;
  }

  /**
   * Pick the best window from a list of candidates.
   *
   * Selection priority:
   * 1. Preferred window IDs (if provided and valid)
   * 2. Normal windows (layer 0) over utility/popup windows (layer > 0)
   * 3. Windows with meaningful titles (not "Window", empty, or app name)
   * 4. Frontmost windows
   * 5. Larger windows (as tiebreaker)
   */
  private pickBestWindow(
    windows: EnumeratedWindow[],
    preferredIds: string[]
  ): EnumeratedWindow | null {
    if (windows.length === 0) {
      return null;
    }

    // First try preferred IDs - pick the highest scored among them
    if (preferredIds.length) {
      const preferredWindows = windows.filter(window => preferredIds.includes(String(window.id)));
      if (preferredWindows.length === 1) {
        return preferredWindows[0];
      }
      if (preferredWindows.length > 1) {
        return preferredWindows.reduce((best, current) =>
          this.getWindowScore(current) > this.getWindowScore(best) ? current : best
        );
      }
    }

    // Pick the highest scored window overall
    return windows.reduce((best, current) =>
      this.getWindowScore(current) > this.getWindowScore(best) ? current : best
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
