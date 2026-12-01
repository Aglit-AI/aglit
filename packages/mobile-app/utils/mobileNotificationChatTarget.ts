import { parseCompositeEmployeeId } from '../lib/mobileAppHelpers';
import type { ActiveChatTarget } from '../types/mobileApp';
import { ACCOUNT_SESSION_SYNC_PATH } from '@aglit-ai/types';

const normalizeNonEmptyString = (value: string | null | undefined): string | null => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.length > 0 ? trimmed : null;
};

const urlReferencesSessionId = (url: string | null | undefined, sessionId: string): boolean => {
  if (!url) return false;
  try {
    const { pathname, searchParams } = new URL(url);
    return searchParams.get('sessionId') === sessionId ||
      searchParams.get('session') === sessionId ||
      pathname.split('/').includes(encodeURIComponent(sessionId));
  } catch {
    return false;
  }
};

export const isSessionHandoffDocument = (url: string | null | undefined): boolean => {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    // The Console's own landing page (This Phone, or no employee selected yet)
    // also lives at "/", marked with client=mobile. Only the bare root is the
    // inline handoff form; treating the landing page as a handoff left
    // notification taps on the new chat page.
    return parsed.href === 'about:blank' ||
      (parsed.pathname === '/' && parsed.searchParams.get('client') !== 'mobile') ||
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

function matchesNotificationPage(target: ActiveChatTarget, url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const { pathname, searchParams } = new URL(url);
    const page = pathname.replace(/\/$/, '');
    if (target.pipeline) {
      return page === '/projects' && searchParams.get('view') === 'pipelines' &&
        searchParams.get('pipelineDeviceId') === target.deviceId &&
        searchParams.get('pipelineId') === target.pipeline.pipelineId &&
        searchParams.get('pipelineRunId') === target.pipeline.runId &&
        searchParams.get('pipelineAttemptId') === target.pipeline.attemptId;
    }
    return !!target.task && page === '/tasks' &&
      searchParams.get('deviceId') === target.deviceId &&
      searchParams.get('taskId') === target.task.taskId &&
      searchParams.get('taskAction') === (target.task.action ?? null);
  } catch {
    return false;
  }
}

export const reconcileNotificationChatTargetForUrl = (
  target: ActiveChatTarget | null,
  url: string | null | undefined
): ActiveChatTarget | null => {
  if (!target) {
    return null;
  }

  const normalizedSessionId = normalizeNonEmptyString(target.sessionId ?? null);
  if (!normalizedSessionId) {
    return (target.pipeline || target.task) && !matchesNotificationPage(target, url) ? target : null;
  }

  // A native session handoff loads its form and sync endpoint before the
  // requested chat. These document events are not user navigation away.
  if (isSessionHandoffDocument(url)) {
    return target;
  }

  if (!urlReferencesSessionId(url, normalizedSessionId)) {
    // Document loads can report the prior route. The authenticated route
    // bridge owns navigation away from a chat.
    return target;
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

type NotificationChatDestination = {
  deviceId: string | null | undefined;
  sessionId: string | null | undefined;
  employeeId?: string | null | undefined;
};

export function matchesNotificationChatDestination(
  target: ActiveChatTarget,
  destination: NotificationChatDestination
): boolean {
  const sessionId = normalizeNonEmptyString(destination.sessionId);
  return Boolean(sessionId &&
    normalizeNonEmptyString(target.sessionId) === sessionId &&
    normalizeNonEmptyString(target.deviceId) === normalizeNonEmptyString(destination.deviceId) &&
    parseCompositeEmployeeId(target.employeeId).employeeId === normalizeNonEmptyString(destination.employeeId));
}

export const reconcileNotificationChatTargetForSession = (
  target: ActiveChatTarget | null,
  destination: NotificationChatDestination
): ActiveChatTarget | null => {
  // A ready event confirms a requested chat. It cannot redirect a native tap
  // or turn a task/Pipeline notification into the chat previously on screen.
  if (!target || !matchesNotificationChatDestination(target, destination)) return target;

  if (!target.openLoadingImmediately && !target.pendingLaunchMessage && !target.loginToken) {
    return target;
  }
  return {
    ...target,
    openLoadingImmediately: false,
    pendingLaunchMessage: undefined,
    loginToken: null,
  };
};
