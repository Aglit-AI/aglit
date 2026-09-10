import type { ActiveChatTarget } from '../types/mobileApp';

const normalizeNonEmptyString = (value: string | null | undefined): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.length > 0 ? trimmed : null;
};

const decodeUrlPathSegments = (url: string): string[] => {
  try {
    const parsed = new URL(url);
    return parsed.pathname
      .split('/')
      .filter(Boolean)
      .map(segment => {
        try {
          return decodeURIComponent(segment);
        } catch {
          return segment;
        }
      });
  } catch {
    return [];
  }
};

const urlReferencesSessionId = (url: string | null | undefined, sessionId: string): boolean => {
  const normalizedUrl = normalizeNonEmptyString(url);
  if (!normalizedUrl) {
    return true;
  }

  const pathSegments = decodeUrlPathSegments(normalizedUrl);
  if (pathSegments.includes(sessionId)) {
    return true;
  }

  return (
    normalizedUrl.includes(encodeURIComponent(sessionId)) ||
    normalizedUrl.includes(`/chats/${sessionId}`) ||
    normalizedUrl.includes(sessionId)
  );
};

export const matchesNotificationChatScope = (
  target: ActiveChatTarget | null,
  deviceId: string | null | undefined,
  workspaceId: string | null | undefined
): target is ActiveChatTarget => {
  const normalizedTargetDeviceId = normalizeNonEmptyString(target?.deviceId ?? null);
  const normalizedTargetWorkspaceId = normalizeNonEmptyString(target?.workspaceId ?? null);
  const normalizedTargetSessionId = normalizeNonEmptyString(target?.sessionId ?? null);
  return Boolean(
    normalizedTargetDeviceId &&
      normalizedTargetSessionId &&
      normalizedTargetDeviceId === normalizeNonEmptyString(deviceId) &&
      normalizedTargetWorkspaceId === normalizeNonEmptyString(workspaceId)
  );
};

export const reconcileNotificationChatTargetForUrl = (
  target: ActiveChatTarget | null,
  url: string | null | undefined
): ActiveChatTarget | null => {
  if (!target) {
    return null;
  }

  const normalizedSessionId = normalizeNonEmptyString(target.sessionId ?? null);
  if (!normalizedSessionId) {
    return null;
  }

  // A native session handoff loads its form and sync endpoint before the
  // requested chat. These document events are not user navigation away.
  if (url) {
    try {
      const parsed = new URL(url);
      if (
        parsed.href === 'about:blank' ||
        parsed.pathname === '/' ||
        parsed.pathname === '/remote-access/api/session/sync'
      ) {
        return target;
      }
    } catch {
      return target;
    }
  }

  if (!urlReferencesSessionId(url, normalizedSessionId)) {
    return null;
  }

  const hasPendingLaunchMessage = Boolean(normalizeNonEmptyString(target.pendingLaunchMessage));
  const hasLoginToken = Boolean(normalizeNonEmptyString(target.loginToken));
  if (!hasPendingLaunchMessage && !hasLoginToken) {
    return target;
  }

  return {
    ...target,
    pendingLaunchMessage: undefined,
    loginToken: null,
  };
};

export const reconcileNotificationChatTargetForSession = (
  target: ActiveChatTarget | null,
  params: {
    deviceId: string | null | undefined;
    workspaceId: string | null | undefined;
    sessionId: string | null | undefined;
    agentId?: string | null | undefined;
  }
): ActiveChatTarget | null => {
  if (!target) {
    return null;
  }

  const normalizedSessionId = normalizeNonEmptyString(params.sessionId);
  if (!normalizedSessionId) {
    return target;
  }

  if (
    normalizeNonEmptyString(target.deviceId) !== normalizeNonEmptyString(params.deviceId) ||
    normalizeNonEmptyString(target.workspaceId) !== normalizeNonEmptyString(params.workspaceId)
  ) {
    return target;
  }

  const normalizedAgentId = normalizeNonEmptyString(params.agentId);
  const normalizedTargetAgentId = normalizeNonEmptyString(target.agentId);
  const hasPendingLaunchMessage = Boolean(normalizeNonEmptyString(target.pendingLaunchMessage));
  const hasLoginToken = Boolean(normalizeNonEmptyString(target.loginToken));
  if (
    normalizeNonEmptyString(target.sessionId) === normalizedSessionId &&
    (!normalizedAgentId || normalizedTargetAgentId === normalizedAgentId) &&
    !hasPendingLaunchMessage &&
    !hasLoginToken
  ) {
    return target;
  }

  return {
    ...target,
    sessionId: normalizedSessionId,
    ...(normalizedAgentId ? { agentId: normalizedAgentId } : {}),
    pendingLaunchMessage: undefined,
    loginToken: null,
  };
};
