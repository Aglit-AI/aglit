import { LiveStreamStreamIdService } from '../../live-stream/stream-id-service';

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
): string => LiveStreamStreamIdService.deriveDesktopStreamId(sessionId, payload);

export const deriveBrowserStreamId = (
  sessionId: string,
  options?: { browserId?: string | null; metadata?: Record<string, unknown> | null }
): string => LiveStreamStreamIdService.deriveBrowserStreamId(sessionId, options);

export const deriveTerminalStreamId = (sessionId: string, terminalId?: string | null): string =>
  LiveStreamStreamIdService.deriveTerminalStreamId(sessionId, terminalId);
