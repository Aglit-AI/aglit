import { sanitizeStreamId } from '../../../../utils/stream-snapshot-utils';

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
  return (
    identifier.includes('browser') ||
    identifier.includes('webview') ||
    identifier.includes('chromium') ||
    identifier.includes('screencast')
  );
};

export const isDesktopToolEvent = (eventData: any): boolean => {
  if (!eventData) {
    return false;
  }

  const streamMode =
    typeof eventData.metadata?.desktopStreamMode === 'string'
      ? (eventData.metadata.desktopStreamMode as string)
      : null;
  if (streamMode) {
    console.log(`🔍 [isDesktopToolEvent] desktopStreamMode detected: ${streamMode}`);
    return true;
  }

  const hasDesktopApp = !!eventData.metadata?.desktopAppleBundleId;
  if (hasDesktopApp) {
    console.log(
      `🔍 [isDesktopToolEvent] desktopAppleBundleId found: ${eventData.metadata.desktopAppleBundleId}`
    );
    return true;
  }

  console.log(
    `🔍 [isDesktopToolEvent] toolName: "${eventData.toolName}", hasDesktopApp: ${hasDesktopApp}`
  );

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
  const rawBundleId =
    (metadata && typeof metadata.desktopAppleBundleId === 'string'
      ? (metadata.desktopAppleBundleId as string)
      : undefined) ||
    (typeof payload?.appBundleId === 'string' ? (payload.appBundleId as string) : undefined) ||
    (typeof payload?.bundleId === 'string' ? (payload.bundleId as string) : undefined) ||
    'app';
  const sanitizedBundle = sanitizeStreamId(rawBundleId);
  const windowIdValue =
    metadata && typeof metadata.windowId !== 'undefined'
      ? metadata.windowId
      : typeof payload?.windowId !== 'undefined'
        ? payload.windowId
        : undefined;
  const windowSuffix =
    windowIdValue !== undefined && windowIdValue !== null
      ? `_window_${sanitizeStreamId(String(windowIdValue))}`
      : '';
  const suffix = `app_${sanitizedBundle}${windowSuffix}`;
  return `${sessionId}:${suffix}`;
};
