import type { SessionConversation, SessionMessageAttachment } from '@aglit-ai/types';

export type NotificationTargetData = Record<string, unknown>;

type NotificationSessionTarget = {
  type: 'session';
  agentId: string;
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

const parseSessionAssetReference = (
  assetUrl?: string | null
): { agentId: string; sessionId: string } | null => {
  if (!assetUrl?.startsWith('/session-assets/')) {
    return null;
  }
  const parts = assetUrl.split('/').filter(Boolean);
  if (parts.length < 3 || parts[0] !== 'session-assets') {
    return null;
  }
  try {
    const agentId = decodeURIComponent(parts[1]).trim();
    const sessionId = decodeURIComponent(parts[2]).trim();
    return agentId && sessionId ? { agentId, sessionId } : null;
  } catch {
    return null;
  }
};

const readSessionAssetReference = (
  data: NotificationTargetData
): { agentId: string; sessionId: string } | null =>
  parseSessionAssetReference(readNonEmptyString(data, 'proofImageUrl')) ??
  parseSessionAssetReference(readNonEmptyString(data, 'imageUrl'));

const readNotificationAgentId = (
  data: NotificationTargetData,
  sessionId?: string | null
): string | undefined => {
  const explicitAgentId = readNonEmptyString(data, 'agentId');
  if (explicitAgentId) {
    return explicitAgentId;
  }
  const assetReference = readSessionAssetReference(data);
  if (!assetReference) {
    return undefined;
  }
  const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (normalizedSessionId && assetReference.sessionId !== normalizedSessionId) {
    return undefined;
  }
  return assetReference.agentId;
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

const appendNotificationContext = (deepLink: string, data: NotificationTargetData): string => {
  try {
    const url = new URL(deepLink);
    if (url.protocol !== 'aglit-ai:') {
      return deepLink;
    }
    const deviceId = readNonEmptyString(data, 'deviceId');
    const workspaceId = readNonEmptyString(data, 'workspaceId');
    if (deviceId && workspaceId && url.hostname === 'session') {
      const sessionId =
        readNonEmptyString(data, 'sessionId') ??
        url.pathname
          .split('/')
          .filter(Boolean)
          .at(1);
      if (sessionId) {
        url.searchParams.delete('deviceId');
        url.searchParams.delete('workspaceId');
        if (hasProofImage(data) && !url.searchParams.has('audit')) {
          url.searchParams.set('audit', '1');
        }
        const query = url.searchParams.toString();
        return `aglit-ai://devices/${encodeURIComponent(deviceId)}/workspaces/${encodeURIComponent(
          workspaceId
        )}/chats/${encodeURIComponent(sessionId)}${query ? `?${query}` : ''}`;
      }
    }
    if (deviceId && url.hostname !== 'devices' && !url.searchParams.has('deviceId')) {
      url.searchParams.set('deviceId', deviceId);
    }
    if (workspaceId && url.hostname !== 'devices' && !url.searchParams.has('workspaceId')) {
      url.searchParams.set('workspaceId', workspaceId);
    }
    if (hasProofImage(data) && !url.searchParams.has('audit')) {
      url.searchParams.set('audit', '1');
    }
    return url.toString();
  } catch {
    return deepLink;
  }
};

export function buildMobileNotificationDeepLink(
  notificationData: NotificationTargetData
): string | undefined {
  const explicitDeepLink = readNonEmptyString(notificationData, 'deepLink');
  if (explicitDeepLink) {
    return appendNotificationContext(explicitDeepLink, notificationData);
  }

  const sessionId = readNonEmptyString(notificationData, 'sessionId');
  if (!sessionId) {
    return undefined;
  }

  const agentId = readNotificationAgentId(notificationData, sessionId) ?? 'root-agent';
  const deviceId = readNonEmptyString(notificationData, 'deviceId');
  const workspaceId = readNonEmptyString(notificationData, 'workspaceId');
  if (deviceId && workspaceId) {
    const params = new URLSearchParams();
    if (hasProofImage(notificationData)) {
      params.set('audit', '1');
    }
    const query = params.toString();
    return `aglit-ai://devices/${encodeURIComponent(deviceId)}/workspaces/${encodeURIComponent(
      workspaceId
    )}/chats/${encodeURIComponent(sessionId)}${query ? `?${query}` : ''}`;
  }

  const params = new URLSearchParams();
  if (deviceId) {
    params.set('deviceId', deviceId);
  }
  if (workspaceId) {
    params.set('workspaceId', workspaceId);
  }
  if (hasProofImage(notificationData)) {
    params.set('audit', '1');
  }
  const query = params.toString();
  return `aglit-ai://session/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}${
    query ? `?${query}` : ''
  }`;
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
  const agentName = options.agentName ?? target.agentId;
  const attachment = proofImageUrl
    ? buildNotificationProofAttachment(proofImageUrl, notificationData)
    : null;

  return {
    id: target.sessionId,
    agentId: target.agentId,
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

const IOS_NATIVE_NOTIFICATION_ACTIONS = new Set([
  'reply',
  'approve',
  'reject',
  'add_todo',
  'reopen_todo',
  'send_clarification',
]);

/**
 * iOS executes background notification actions in AppDelegate so they can finish even when the
 * React Native runtime is suspended. Expo also emits those responses to JavaScript; treating that
 * duplicate delivery as navigation can incorrectly replace the current route with a new chat.
 */
export function isNativeHandledNotificationAction(
  platform: string,
  actionIdentifier?: string | null
): boolean {
  return platform === 'ios' && IOS_NATIVE_NOTIFICATION_ACTIONS.has(actionIdentifier?.trim() ?? '');
}
