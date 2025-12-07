import { sanitizeStreamId } from './stream-snapshot-service';

/** Well-known app IDs for non-native capture surfaces */
const WELL_KNOWN_APP_IDS = {
  TERMINAL: 'terminal',
  DESKTOP: 'desktop',
} as const;

export class LiveStreamStreamIdService {
  /**
   * Unified stream ID derivation from appId/windowId.
   *
   * @param sessionId - The session ID
   * @param appId - Bundle ID or well-known ID ('terminal', 'desktop')
   * @param windowId - Window/instance identifier (optional)
   * @returns Consistent stream ID
   */
  static deriveStreamId(sessionId: string, appId: string, windowId?: string): string {
    const normalizedAppId = appId?.trim().toLowerCase() || 'unknown';

    // Handle well-known app IDs
    switch (normalizedAppId) {
      case WELL_KNOWN_APP_IDS.TERMINAL:
        return this.deriveTerminalStreamId(sessionId, windowId);

      case WELL_KNOWN_APP_IDS.DESKTOP: {
        // windowId is displayId for desktop
        const displayId = windowId || '1';
        return `${sessionId}:desktop:display${sanitizeStreamId(displayId)}`;
      }

      default:
        // Native app (including browsers) - use bundle ID and optional window ID
        return this.deriveDesktopStreamId(sessionId, {
          appId: appId,
          windowId: windowId,
        });
    }
  }

  static deriveDesktopStreamId(
    sessionId: string,
    payload: Record<string, unknown> | undefined
  ): string {
    const metadata =
      payload && typeof payload.metadata === 'object'
        ? (payload.metadata as Record<string, unknown>)
        : undefined;

    const pick = (...keys: string[]): unknown => {
      for (const key of keys) {
        const source = metadata && key in metadata ? metadata : payload;
        if (!source) continue;
        const value = (source as Record<string, unknown>)[key];
        if (value !== undefined) {
          return value;
        }
      }
      return undefined;
    };

    const displayCandidate = pick('display', 'displayId', 'screenId');

    const rawBundleId =
      (metadata && typeof metadata.desktopAppleBundleId === 'string'
        ? (metadata.desktopAppleBundleId as string)
        : undefined) ||
      (typeof payload?.appBundleId === 'string' ? (payload.appBundleId as string) : undefined) ||
      (typeof payload?.appId === 'string' ? (payload.appId as string) : undefined) ||
      null;

    const streamMode =
      typeof metadata?.desktopStreamMode === 'string'
        ? (metadata.desktopStreamMode as string)
        : undefined;
    const hasBundleId = typeof rawBundleId === 'string' && rawBundleId.trim().length > 0;

    if (streamMode === 'app' || hasBundleId) {
      const windowTitleRaw =
        (metadata && typeof metadata.windowTitle === 'string'
          ? (metadata.windowTitle as string)
          : undefined) ||
        (typeof payload?.windowTitle === 'string' ? (payload.windowTitle as string) : undefined) ||
        null;
      const windowIdValue =
        metadata && typeof metadata.windowId !== 'undefined'
          ? metadata.windowId
          : typeof payload?.windowId !== 'undefined'
            ? payload.windowId
            : undefined;

      const normalizedWindowId =
        windowIdValue !== undefined && windowIdValue !== null
          ? typeof windowIdValue === 'string'
            ? windowIdValue
            : `window:${windowIdValue}:0`
          : undefined;

      const windowSuffix =
        normalizedWindowId !== undefined
          ? `_window_${sanitizeStreamId(normalizedWindowId)}`
          : windowTitleRaw
            ? `_window_${sanitizeStreamId(windowTitleRaw)}`
            : '';

      const bundleSuffix = rawBundleId
        ? `app_${sanitizeStreamId(rawBundleId)}${windowSuffix}`
        : `app${windowSuffix}`;
      return `${sessionId}:${bundleSuffix}`;
    }

    if (
      displayCandidate !== undefined &&
      displayCandidate !== null &&
      String(displayCandidate).trim().length > 0
    ) {
      const sanitizedDisplay = sanitizeStreamId(String(displayCandidate));
      return `${sessionId}:desktop:display${sanitizedDisplay}`;
    }

    return `${sessionId}:desktop:display1`;
  }

  static deriveBrowserStreamId(
    sessionId: string,
    options?: { windowId?: string | null; metadata?: Record<string, unknown> | null }
  ): string {
    const metadata = options?.metadata;
    const candidate =
      options?.windowId ??
      (metadata && typeof metadata.windowId === 'string'
        ? (metadata.windowId as string)
        : undefined) ??
      (metadata && typeof (metadata as any).windowId === 'string'
        ? ((metadata as any).windowId as string)
        : undefined) ??
      'default';

    const normalized =
      typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : 'default';
    const withoutPrefix = normalized.startsWith('browser-')
      ? normalized.slice('browser-'.length)
      : normalized;
    const sanitized = sanitizeStreamId(withoutPrefix);
    return `${sessionId}:browser:${sanitized}`;
  }

  static deriveTerminalStreamId(sessionId: string, windowId?: string | null): string {
    const normalized =
      typeof windowId === 'string' && windowId.trim().length > 0
        ? windowId.trim()
        : 'default';
    const sanitized = sanitizeStreamId(normalized);
    return `${sessionId}:terminal:${sanitized}`;
  }
}
