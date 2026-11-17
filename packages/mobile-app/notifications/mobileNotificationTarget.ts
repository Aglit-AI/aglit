import { parseDeepLink } from '../links/mobileDeepLinks';
import { buildNativeEmployeeChatLink, type SessionConversation, type SessionMessageAttachment } from '@aglit-ai/types';

export type NotificationTargetData = Record<string, unknown>;

type NotificationSessionTarget = {
  type: 'session';
  employeeId: string;
  sessionId: string;
};

type NotificationSessionSnapshotOptions = {
  agentName?: string | null;
  title?: string | null;
};

type NotificationResponseIdentity = {
  actionIdentifier?: unknown;
  notification?: {
    request?: {
      identifier?: unknown;
    };
  };
};

const readNonEmptyString = (data: NotificationTargetData, key: string): string | undefined => {
  const value = data[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
};

const hasProofImage = (data: NotificationTargetData): boolean =>
  Boolean(readNonEmptyString(data, 'proofImageUrl') ?? readNonEmptyString(data, 'imageUrl'));

const shouldOpenProofAudit = (data: NotificationTargetData): boolean =>
  hasProofImage(data) && readNonEmptyString(data, 'type') !== 'tool_approval_required';

const parseSessionAssetReference = (
  assetUrl?: string | null
): { employeeId: string; sessionId: string } | null => {
  if (!assetUrl?.startsWith('/session-assets/')) {
    return null;
  }
  const parts = assetUrl.split('/').filter(Boolean);
  if (parts.length < 3 || parts[0] !== 'session-assets') {
    return null;
  }
  try {
    const employeeId = decodeURIComponent(parts[1]).trim();
    const sessionId = decodeURIComponent(parts[2]).trim();
    return employeeId && sessionId ? { employeeId, sessionId } : null;
  } catch {
    return null;
  }
};

const readSessionAssetReference = (
  data: NotificationTargetData
): { employeeId: string; sessionId: string } | null =>
  parseSessionAssetReference(readNonEmptyString(data, 'proofImageUrl')) ??
  parseSessionAssetReference(readNonEmptyString(data, 'imageUrl'));

const readNotificationEmployeeId = (
  data: NotificationTargetData,
  sessionId?: string | null
): string | undefined => {
  const explicitEmployeeId = readNonEmptyString(data, 'employeeId');
  if (explicitEmployeeId) {
    return explicitEmployeeId;
  }
  const assetReference = readSessionAssetReference(data);
  if (!assetReference) {
    return undefined;
  }
  const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (normalizedSessionId && assetReference.sessionId !== normalizedSessionId) {
    return undefined;
  }
  return assetReference.employeeId;
};

const readNotificationText = (
  data: NotificationTargetData,
  ...keys: string[]
): string | undefined => {
  for (const key of keys) {
    const value = readNonEmptyString(data, key);
    if (value) {
      return value;
    }
  }
  return undefined;
};

const buildNotificationProofAttachment = (
  proofImageUrl: string,
  data: NotificationTargetData
): SessionMessageAttachment => {
  const name =
    readNotificationText(data, 'proofImageName', 'imageName', 'filename') ??
    'Notification proof image';
  const mimeType =
    readNotificationText(data, 'proofImageMimeType', 'imageMimeType', 'mimeType') ?? 'image/png';
  const attachment: SessionMessageAttachment = {
    name,
    mimeType,
    renderAs: 'image',
    url: proofImageUrl,
    previewUrl: proofImageUrl,
  };
  if (proofImageUrl.startsWith('/session-assets/')) {
    attachment.sessionAssetUri = proofImageUrl;
    attachment.previewSessionAssetUri = proofImageUrl;
  }
  return attachment;
};

export function buildMobileNotificationDeepLink(
  notificationData: NotificationTargetData
): string | undefined {
  const explicitLink = readNonEmptyString(notificationData, 'deepLink');
  const parsed = explicitLink ? parseDeepLink(explicitLink) : null;
  const linkedChat = parsed?.type === 'session' ? parsed : null;
  const sessionId = readNonEmptyString(notificationData, 'sessionId') ?? linkedChat?.sessionId;
  if (!sessionId) return undefined;

  const employeeId = readNotificationEmployeeId(notificationData, sessionId) ??
    linkedChat?.employeeId ?? 'root-agent';
  // Native callers supply the device from the verified notification signature.
  // A saved URL can refer to a retired route or carry old ownership metadata.
  const deviceId = readNonEmptyString(notificationData, 'deviceId') ?? linkedChat?.deviceId;
  const sameChat = linkedChat?.sessionId === sessionId && linkedChat.employeeId === employeeId &&
    (!linkedChat.deviceId || linkedChat.deviceId === deviceId);
  const url = new URL(buildNativeEmployeeChatLink(employeeId, { deviceId, sessionId }));
  if (shouldOpenProofAudit(notificationData) || (sameChat && linkedChat.audit)) {
    url.searchParams.set('audit', '1');
  }
  if (sameChat) {
    if (linkedChat.mode) url.searchParams.set('mode', linkedChat.mode);
    if (linkedChat.loginToken) url.searchParams.set('loginToken', linkedChat.loginToken);
    if (linkedChat.followUp) url.searchParams.set('followup', linkedChat.followUp);
  }
  return url.toString();
}

export function buildMobileNotificationSessionSnapshot(
  notificationData: NotificationTargetData | null | undefined,
  target: NotificationSessionTarget,
  options: NotificationSessionSnapshotOptions = {}
): SessionConversation | null {
  if (!notificationData || target.type !== 'session') {
    return null;
  }
  const proofImageUrl = readNotificationText(notificationData, 'proofImageUrl', 'imageUrl');

  const timestamp = new Date();
  const title =
    readNotificationText(notificationData, 'title', 'notificationTitle') ??
    options.title ??
    'Notification proof';
  const body =
    readNotificationText(notificationData, 'body', 'message', 'notificationBody') ??
    'Notification proof is available.';
  const agentName = options.agentName ?? target.employeeId;
  const attachment = proofImageUrl
    ? buildNotificationProofAttachment(proofImageUrl, notificationData)
    : null;

  return {
    id: target.sessionId,
    employeeId: target.employeeId,
    agentName,
    sessionPath: '',
    startTime: timestamp,
    lastActivity: timestamp,
    title,
    taskId: readNotificationText(notificationData, 'taskId'),
    messages: [
      {
        role: 'assistant',
        content: body,
        timestamp,
        messageType: 'message',
        ...(attachment ? { attachments: [attachment] } : {}),
        metadata: {
          source: 'mobile_notification',
          notificationType: readNotificationText(notificationData, 'type'),
          ...(proofImageUrl ? { proofImageUrl } : {}),
        },
      },
    ],
    toolExecutions: [],
    pausedAction: null,
    sessionContext: {
      __aglitPlaceholderSnapshot: true,
      loadedMessageCount: 1,
      totalMessages: 1,
      loadedToolExecutionCount: 0,
      totalToolCalls: 0,
      hasOlderMessages: true,
      hasOlderToolExecutions: false,
      recentPreviewLatestMessage: body,
      recentPreviewLatestKind: 'message',
      recentPreviewLatestIsReasoning: false,
    },
  };
}

export function buildMobileNotificationResponseDeepLink(
  notificationData: NotificationTargetData,
  actionIdentifier?: string | null,
  _userText?: string | null
): string | undefined {
  const notificationType = readNonEmptyString(notificationData, 'type');
  if (
    notificationType === 'tool_approval_required' &&
    actionIdentifier != null &&
    actionIdentifier !== 'view_session'
  ) {
    return undefined;
  }
  return buildMobileNotificationDeepLink(notificationData);
}

export function resolveMobileNotificationReplyText(
  notificationData: NotificationTargetData,
  actionIdentifier?: string | null,
  userText?: string | null
): string | undefined {
  if (actionIdentifier === 'reply') {
    return typeof userText === 'string' && userText.trim().length > 0 ? userText.trim() : undefined;
  }
  return undefined;
}

export function buildMobileNotificationResponseKey(
  response: NotificationResponseIdentity
): string | undefined {
  const identifier = response.notification?.request?.identifier;
  if (typeof identifier !== 'string' || identifier.trim().length === 0) {
    return undefined;
  }
  const actionIdentifier =
    typeof response.actionIdentifier === 'string' && response.actionIdentifier.trim().length > 0
      ? response.actionIdentifier.trim()
      : 'default';
  return `${identifier.trim()}:${actionIdentifier}`;
}
