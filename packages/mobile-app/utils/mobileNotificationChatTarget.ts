import type { ActiveChatTarget } from '../types/mobileApp';
import { ACCOUNT_SESSION_SYNC_PATH } from '@aglit-ai/types';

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

const isSessionHandoffDocument = (url: string | null | undefined): boolean => {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.href === 'about:blank' || parsed.pathname === '/' ||
      parsed.pathname === ACCOUNT_SESSION_SYNC_PATH;
  } catch {
    return true;
  }
};

export const matchesNotificationChatScope = (
  target: ActiveChatTarget | null,
  deviceId: string | null | undefined
): target is ActiveChatTarget => {
  const normalizedTargetDeviceId = normalizeNonEmptyString(target?.deviceId ?? null);
  const normalizedTargetSessionId = normalizeNonEmptyString(target?.sessionId ?? null);
  // Pipeline and task targets have no chat session but are still launch targets.
  return Boolean(
    normalizedTargetDeviceId &&
      (normalizedTargetSessionId || target?.pipeline || target?.task) &&
      normalizedTargetDeviceId === normalizeNonEmptyString(deviceId)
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
    // Keep a Pipeline or task launch through the session handoff; once the
    // destination document loads, the launch has been applied.
    return (target.pipeline || target.task) && isSessionHandoffDocument(url) ? target : null;
  }

  // A native session handoff loads its form and sync endpoint before the
  // requested chat. These document events are not user navigation away.
  if (isSessionHandoffDocument(url)) {
    return target;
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
    sessionId: string | null | undefined;
    employeeId?: string | null | undefined;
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
    normalizeNonEmptyString(target.deviceId) !== normalizeNonEmptyString(params.deviceId)
  ) {
    return target;
  }

  const normalizedEmployeeId = normalizeNonEmptyString(params.employeeId);
  const normalizedTargetEmployeeId = normalizeNonEmptyString(target.employeeId);
  const hasPendingLaunchMessage = Boolean(normalizeNonEmptyString(target.pendingLaunchMessage));
  const hasLoginToken = Boolean(normalizeNonEmptyString(target.loginToken));
  if (
    normalizeNonEmptyString(target.sessionId) === normalizedSessionId &&
    (!normalizedEmployeeId || normalizedTargetEmployeeId === normalizedEmployeeId) &&
    !hasPendingLaunchMessage &&
    !hasLoginToken
  ) {
    return target;
  }

  return {
    ...target,
    sessionId: normalizedSessionId,
    ...(normalizedEmployeeId ? { employeeId: normalizedEmployeeId } : {}),
    pendingLaunchMessage: undefined,
    loginToken: null,
  };
};
