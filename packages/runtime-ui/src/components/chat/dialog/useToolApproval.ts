import { buildAppChatUrl, navigateWithinApp } from '../../../utils/appNavigation';
import { useCallback } from 'react';

import type { SessionPausedAction } from '@aglit-ai/types';
import { createToolPresentation, isHiddenEmployeeId, isHiddenSessionId } from '@aglit-ai/types';

type ToolStartPayload = {
  id?: string;
  toolExecutionId?: string;
  executionId?: string;
  toolName?: string;
  name?: string;
  metadata?: Record<string, unknown> | null;
  arguments?: unknown;
  args?: unknown;
  input?: unknown;
  parameters?: unknown;
  requiresApproval?: boolean;
  pendingApproval?: boolean;
  isPendingApproval?: boolean;
  approvalStatus?: string;
  status?: string;
  approvalRequest?: string;
  x_aglit_ai_approval_request?: string;
  displayName?: string;
  response?: Record<string, unknown> | null;
};

const toObjectRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  return value as Record<string, unknown>;
};

const toNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const resolveApprovalRequestText = (
  payload: ToolStartPayload,
  metadata: Record<string, unknown>,
  argumentsRecord: Record<string, unknown>
): string | null => {
  const candidates: unknown[] = [
    argumentsRecord.x_aglit_ai_approval_request,
    payload.x_aglit_ai_approval_request,
    payload.approvalRequest,
    metadata.approvalRequest,
    metadata.x_aglit_ai_approval_request,
  ];
  for (const candidate of candidates) {
    const normalized = toNonEmptyString(candidate);
    if (normalized) {
      return normalized;
    }
  }
  return null;
};

export type ToolApprovalSignal = {
  toolData: ToolStartPayload;
  metadata: Record<string, unknown>;
  argumentsRecord: Record<string, unknown>;
  toolExecutionId: string | null;
  approvalStatus: string | null;
  hasResolvedApprovalStatus: boolean;
  hasApprovalRequest: boolean;
  requiresApproval: boolean;
  isPendingApproval: boolean;
};

export const shouldQueueTextInputForPendingApproval = (
  approvalStatus: string | null | undefined
): boolean => {
  if (typeof approvalStatus !== 'string') {
    return false;
  }
  const normalized = approvalStatus.trim().toLowerCase();
  return normalized === 'pending' || normalized === 'awaiting_approval';
};

export const isStalePendingApprovalError = (value: unknown): boolean => {
  const normalized =
    typeof value === 'string'
      ? value.trim().toLowerCase()
      : value instanceof Error
        ? value.message.trim().toLowerCase()
        : '';
  if (!normalized) {
    return false;
  }
  return (
    normalized.includes('already resolved') ||
    normalized.includes('not found in pending approvals') ||
    normalized.includes('no pending tool approvals') ||
    normalized.includes('pending approval not found') ||
    normalized.includes('no pending approval remains')
  );
};

/**
 * Accepts either a raw tool payload or a full event with `data`,
 * then derives normalized approval state used by both text and voice UIs.
 */
export const resolveToolApprovalSignal = (payloadOrEvent: unknown): ToolApprovalSignal | null => {
  const eventRecord = toObjectRecord(payloadOrEvent);
  const nestedData = toObjectRecord(eventRecord?.data);
  const payloadRecord = (nestedData ?? eventRecord) as ToolStartPayload | null;
  if (!payloadRecord) {
    return null;
  }

  const metadataRecord = toObjectRecord(payloadRecord.metadata) ?? {};
  const argumentsRecord =
    toObjectRecord(payloadRecord.arguments) ??
    toObjectRecord(payloadRecord.args) ??
    toObjectRecord(payloadRecord.input) ??
    toObjectRecord(payloadRecord.parameters) ??
    {};

  const toolExecutionId =
    toNonEmptyString(payloadRecord.id) ??
    toNonEmptyString(payloadRecord.toolExecutionId) ??
    toNonEmptyString(payloadRecord.executionId) ??
    toNonEmptyString(metadataRecord.toolExecutionId) ??
    toNonEmptyString(metadataRecord.executionId);

  const approvalStatusRaw =
    toNonEmptyString(payloadRecord.approvalStatus) ??
    toNonEmptyString(metadataRecord.approvalStatus);
  const executionStatus =
    (
      toNonEmptyString(payloadRecord.status) ?? toNonEmptyString(metadataRecord.status)
    )?.toLowerCase() ?? null;
  // A pending execution can be a waiter; only approval-specific pending state is a decision.
  const approvalStatus =
    approvalStatusRaw?.toLowerCase() ?? (executionStatus === 'pending' ? null : executionStatus);
  const hasExplicitPendingStatus =
    approvalStatus === 'pending' ||
    approvalStatus === 'awaiting_approval' ||
    approvalStatus === 'pending_approval' ||
    executionStatus === 'awaiting_approval' ||
    executionStatus === 'pending_approval';
  const hasResolvedApprovalStatus =
    approvalStatus === 'approved' ||
    approvalStatus === 'rejected' ||
    approvalStatus === 'not_required';
  const responseRecord = toObjectRecord(payloadRecord.response);
  const responseStatus = toNonEmptyString(responseRecord?.status)?.toLowerCase() ?? null;
  const hasApprovalRequest =
    resolveApprovalRequestText(payloadRecord, metadataRecord, argumentsRecord) !== null;
  const executeToolsParentExecutionId =
    toNonEmptyString(metadataRecord.executeToolsParentExecutionId) ??
    toNonEmptyString(metadataRecord.parentExecutionId);
  const isExecuteToolsChildCall =
    executeToolsParentExecutionId !== null || metadataRecord.executeToolsChildCall === true;
  const requiresApproval =
    !isExecuteToolsChildCall &&
    (payloadRecord.requiresApproval === true || metadataRecord.requiresApproval === true);
  const isPendingApproval =
    !isExecuteToolsChildCall &&
    !hasResolvedApprovalStatus &&
    (hasExplicitPendingStatus ||
      responseStatus === 'pending_approval' ||
      payloadRecord.pendingApproval === true ||
      (payloadRecord as Record<string, unknown>).isPendingApproval === true ||
      metadataRecord.pendingApproval === true ||
      metadataRecord.isPendingApproval === true);

  return {
    toolData: payloadRecord,
    metadata: metadataRecord,
    argumentsRecord,
    toolExecutionId,
    approvalStatus,
    hasResolvedApprovalStatus,
    hasApprovalRequest,
    requiresApproval,
    isPendingApproval,
  };
};

type BuildPendingApprovalFromToolStartParams = {
  executionId: string;
  toolData: ToolStartPayload;
  eventTimestamp: Date;
  employeeId: string;
  sessionId: string;
};

export const buildPendingApprovalFromToolStart = ({
  executionId,
  toolData,
  eventTimestamp,
  employeeId,
  sessionId,
}: BuildPendingApprovalFromToolStartParams): SessionPausedAction => {
  const approvalSignal = resolveToolApprovalSignal(toolData);
  const metadata = approvalSignal?.metadata ?? {};
  const argumentsRecord = {
    ...((approvalSignal?.argumentsRecord ?? {}) as Record<string, any>),
  };
  const resolvedToolId =
    typeof metadata.resolvedToolId === 'string' && metadata.resolvedToolId.trim().length > 0
      ? metadata.resolvedToolId.trim()
      : null;
  const toolName =
    (typeof toolData.toolName === 'string' && toolData.toolName.trim().length > 0
      ? toolData.toolName.trim()
      : null) ||
    (typeof toolData.name === 'string' && toolData.name.trim().length > 0
      ? toolData.name.trim()
      : null) ||
    resolvedToolId ||
    'tool';
  const displayName =
    (typeof toolData.displayName === 'string' && toolData.displayName.trim().length > 0
      ? toolData.displayName.trim()
      : null) ||
    (typeof metadata.displayName === 'string' && metadata.displayName.trim().length > 0
      ? (metadata.displayName as string).trim()
      : null) ||
    toolName;
  const approvalRequest =
    resolveApprovalRequestText(toolData, metadata, argumentsRecord) ?? undefined;
  const message =
    typeof argumentsRecord.x_aglit_ai_tool_reason === 'string' &&
    argumentsRecord.x_aglit_ai_tool_reason.trim().length > 0
      ? argumentsRecord.x_aglit_ai_tool_reason.trim()
      : undefined;

  const normalizedToolId = (resolvedToolId ?? toolName ?? '').trim().toLowerCase();
  const isBrowserPendingTool =
    normalizedToolId === 'p1_browser' || normalizedToolId.startsWith('p1_browser_');
  if (isBrowserPendingTool) {
    const browserHintKeys = [
      'url',
      'currentUrl',
      'href',
      'domain',
      'website',
      'websiteName',
      'siteName',
      'tabName',
      'windowName',
      'streamLabel',
      'title',
    ] as const;
    for (const key of browserHintKeys) {
      if (
        (argumentsRecord[key] === undefined || argumentsRecord[key] === null) &&
        typeof metadata[key] === 'string' &&
        (metadata[key] as string).trim().length > 0
      ) {
        argumentsRecord[key] = (metadata[key] as string).trim();
      }
    }
  }

  return {
    id: executionId,
    type: 'tool',
    status: 'pending',
    createdAt: eventTimestamp,
    employeeId,
    sessionId,
    tool: {
      name: toolName,
      presentation: createToolPresentation({
        toolName,
        resolvedToolId: resolvedToolId ?? toolName,
        displayName,
        actionLabel:
          typeof metadata.actionLabel === 'string' ? (metadata.actionLabel as string) : undefined,
        appIcon: typeof metadata.appIcon === 'string' ? metadata.appIcon : undefined,
        appId: typeof metadata.appId === 'string' ? metadata.appId : undefined,
      }),
      arguments: argumentsRecord,
      metadata: {
        ...metadata,
        displayName,
        ...(resolvedToolId ? { resolvedToolId } : {}),
      },
    },
    streamId: typeof metadata.streamId === 'string' ? metadata.streamId : undefined,
    appId: typeof metadata.appId === 'string' ? metadata.appId : undefined,
    appName: typeof metadata.appName === 'string' ? metadata.appName : undefined,
    windowId: typeof metadata.windowId === 'string' ? metadata.windowId : undefined,
    tabId:
      typeof metadata.tabId === 'string'
        ? metadata.tabId
        : typeof metadata.tabId === 'number' && Number.isFinite(metadata.tabId)
          ? String(Math.trunc(metadata.tabId))
          : undefined,
    tabName: typeof metadata.tabName === 'string' ? metadata.tabName : undefined,
    windowName: typeof metadata.windowName === 'string' ? metadata.windowName : undefined,
    appIcon: typeof metadata.appIcon === 'string' ? metadata.appIcon : undefined,
    approvalRequest,
    message,
  };
};

type UseToolApprovalNotificationsParams = {
  employeeId: string;
  resolvedEmployeeId?: string | null;
};

const approvalNotificationCacheGlobalKey = '__aglit_tool_approval_notification_cache__';

type GlobalWithApprovalNotificationCache = typeof globalThis & {
  [approvalNotificationCacheGlobalKey]?: Set<string>;
};

const getApprovalNotificationCache = (): Set<string> => {
  const globalValue = globalThis as GlobalWithApprovalNotificationCache;
  if (!globalValue[approvalNotificationCacheGlobalKey]) {
    globalValue[approvalNotificationCacheGlobalKey] = new Set<string>();
  }
  return globalValue[approvalNotificationCacheGlobalKey];
};

export const useToolApprovalNotifications = ({
  employeeId,
  resolvedEmployeeId,
}: UseToolApprovalNotificationsParams) => {
  const showToolApprovalNotification = useCallback(
    (approvalId: string, trackedSessionId: string) => {
      if (isHiddenSessionId(trackedSessionId) || isHiddenEmployeeId(resolvedEmployeeId ?? employeeId)) {
        return;
      }
      const cache = getApprovalNotificationCache();
      const notificationKey = `${trackedSessionId}:${approvalId}`;
      if (cache.has(notificationKey)) {
        return;
      }
      cache.add(notificationKey);

      const notificationTitle = 'Aglit AI';
      const notificationBody = 'An agent is asking for your approval';

      if (window.electronAPI?.showNotification) {
        window.electronAPI
          .showNotification({
            title: notificationTitle,
            body: notificationBody,
            silent: false,
          })
          .catch(error => {
            console.error('📢 [ToolApproval] Notification error:', error);
          });
        return;
      }

      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const chatUrl = buildAppChatUrl(employeeId, trackedSessionId);
        const notification = new Notification(notificationTitle, {
          body: notificationBody,
          icon: '/logo.png',
          tag: `tool-approval-${approvalId}`,
        });
        notification.onclick = () => {
          window.focus();
          if (!navigateWithinApp(chatUrl)) window.location.assign(chatUrl);
          notification.close();
        };
        return;
      }

      // Keep browser notification permission opt-in. Do not auto-prompt when
      // an approval event arrives; users can grant notifications explicitly.
    },
    [employeeId, resolvedEmployeeId]
  );

  return {
    showToolApprovalNotification,
    hasShownApprovalNotification: (approvalId: string) => {
      const cache = getApprovalNotificationCache();
      if (cache.has(approvalId)) {
        return true;
      }
      for (const key of cache) {
        if (key.endsWith(`:${approvalId}`)) {
          return true;
        }
      }
      return false;
    },
  };
};
