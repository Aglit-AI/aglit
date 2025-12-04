import { sanitizeStreamId } from './stream-snapshot-service';

export class LiveStreamStreamIdService {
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
      (typeof payload?.bundleId === 'string' ? (payload.bundleId as string) : undefined) ||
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
    options?: { browserId?: string | null; metadata?: Record<string, unknown> | null }
  ): string {
    const metadata = options?.metadata;
    const candidate =
      options?.browserId ??
      (metadata && typeof metadata.browserId === 'string'
        ? (metadata.browserId as string)
        : undefined) ??
      (metadata && typeof (metadata as any).browser_id === 'string'
        ? ((metadata as any).browser_id as string)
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

  static deriveTerminalStreamId(sessionId: string, terminalId?: string | null): string {
    const normalized =
      typeof terminalId === 'string' && terminalId.trim().length > 0
        ? terminalId.trim()
        : 'default';
    const sanitized = sanitizeStreamId(normalized);
    return `${sessionId}:terminal:${sanitized}`;
  }
}
