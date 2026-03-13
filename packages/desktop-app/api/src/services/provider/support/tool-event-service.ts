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
  return (
    identifier === 'p1_office' ||
    identifier.startsWith('p1_office_') ||
    identifier === 'p1_photos' ||
    identifier.startsWith('p1_photos_')
  );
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

  if (
    identifier === 'p1_office' ||
    identifier.startsWith('p1_office_') ||
    identifier === 'p1_photos' ||
    identifier.startsWith('p1_photos_')
  ) {
    return true;
  }

  return false;
};

/** @deprecated Just use windowId directly as streamId */
export const deriveDesktopStreamId = (
  _sessionId: string,
  payload: Record<string, unknown> | undefined
): string => payload?.windowId as string;

/** @deprecated Just use windowId directly as streamId */
export const deriveBrowserStreamId = (
  _sessionId: string,
  options?: { windowId?: string | null; metadata?: Record<string, unknown> | null }
): string => options?.windowId as string;

/** @deprecated Just use windowId directly as streamId */
export const deriveTerminalStreamId = (_sessionId: string, windowId: string): string => windowId;
