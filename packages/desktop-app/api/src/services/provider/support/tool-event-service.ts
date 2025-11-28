import { StreamSnapshotService } from '../../live-stream/stream-snapshot-service';

export const resolveToolIdentifier = (
  toolName: string | undefined,
  metadata: Record<string, unknown> | null | undefined
): string | undefined => {
  if (metadata && typeof metadata.toolIdentifier === 'string') {
    return metadata.toolIdentifier;
  }
  if (metadata && typeof metadata.toolId === 'string') {
    return metadata.toolId;
  }
  if (toolName && toolName.trim()) {
    return toolName.trim();
  }
  return undefined;
};

export const isBrowserToolEvent = (eventData: any): boolean => {
  if (!eventData) {
    return false;
  }
  const identifier = resolveToolIdentifier(eventData.toolName, eventData.metadata);
  if (!identifier) {
    return false;
  }
  // Check provider name first (most reliable)
  if (identifier.startsWith('p1_browser_')) {
    return true;
  }
  // Fallback to legacy pattern matching
  return (
    identifier.includes('browser') ||
    identifier.includes('webview') ||
    identifier.includes('chromium') ||
    identifier.includes('screencast')
  );
};

export const isTerminalToolEvent = (eventData: any): boolean => {
  if (!eventData) {
    return false;
  }
  const identifier = resolveToolIdentifier(eventData.toolName, eventData.metadata);
  if (!identifier) {
    return false;
  }
  // Check provider name first (most reliable)
  if (identifier.startsWith('p1_terminal_')) {
    return true;
  }
  // Fallback to legacy pattern matching
  return identifier.includes('terminal');
};

export const isAppToolEvent = (eventData: any): boolean => {
  if (!eventData) {
    return false;
  }
  const identifier = resolveToolIdentifier(eventData.toolName, eventData.metadata);
  if (!identifier) {
    return false;
  }
  // Check provider name (app provider tools)
  return identifier.startsWith('p1_app_');
};

export const isDesktopToolEvent = (eventData: any): boolean => {
  if (!eventData) {
    return false;
  }

  const identifier = resolveToolIdentifier(eventData.toolName, eventData.metadata);
  if (!identifier) {
    return false;
  }

  if (identifier.startsWith('p1_desktop_')) {
    return true;
  }

  if (identifier.startsWith('p1_app_')) {
    return true;
  }

  return false;
};

export const deriveDesktopStreamId = (
  sessionId: string,
  payload: Record<string, unknown> | undefined
): string => {
  const metadata =
    payload && typeof payload.metadata === 'object'
      ? (payload.metadata as Record<string, unknown>)
      : undefined;
  const displayCandidate =
    metadata && metadata.display !== undefined
      ? metadata.display
      : metadata && metadata.displayId !== undefined
        ? metadata.displayId
        : metadata && metadata.screenId !== undefined
          ? metadata.screenId
          : payload && payload.display !== undefined
            ? payload.display
            : payload && payload.displayId !== undefined
              ? payload.displayId
              : payload && payload.screenId !== undefined
                ? payload.screenId
                : undefined;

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

  // Prefer app streams when bundle information is present or mode is explicitly app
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
        ? `_window_${StreamSnapshotService.sanitizeStreamId(normalizedWindowId)}`
        : windowTitleRaw
          ? `_window_${StreamSnapshotService.sanitizeStreamId(windowTitleRaw)}`
          : '';

    const suffix = rawBundleId
      ? `app_${StreamSnapshotService.sanitizeStreamId(rawBundleId)}${windowSuffix}`
      : `app${windowSuffix}`;
    return `${sessionId}:${suffix}`;
  }

  if (
    displayCandidate !== undefined &&
    displayCandidate !== null &&
    String(displayCandidate).trim().length > 0
  ) {
    const sanitizedDisplay = StreamSnapshotService.sanitizeStreamId(String(displayCandidate));
    return `${sessionId}:desktop:display${sanitizedDisplay}`;
  }

  // Fallback to generic app stream identifier when no display/bundle data is present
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
      ? `_window_${StreamSnapshotService.sanitizeStreamId(normalizedWindowId)}`
      : windowTitleRaw
        ? `_window_${StreamSnapshotService.sanitizeStreamId(windowTitleRaw)}`
        : '';

  const suffix = rawBundleId
    ? `app_${StreamSnapshotService.sanitizeStreamId(rawBundleId)}${windowSuffix}`
    : `app${windowSuffix}`;
  return `${sessionId}:${suffix}`;
};

export const deriveBrowserStreamId = (
  sessionId: string,
  options?: { browserId?: string | null; metadata?: Record<string, unknown> | null }
): string => {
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
  // Strip leading "browser-" prefix if present to avoid double "browser" in path
  // (e.g., sessionId:browser:browser-UUID -> sessionId:browser:UUID)
  const withoutPrefix = normalized.startsWith('browser-')
    ? normalized.slice('browser-'.length)
    : normalized;
  const sanitized = StreamSnapshotService.sanitizeStreamId(withoutPrefix);
  return `${sessionId}:browser:${sanitized}`;
};
