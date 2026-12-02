import { parseDeepLink } from '../links/mobileDeepLinks';
import type { PipelineNavigationTarget, TaskNavigationTarget } from '../types/mobileApp';
import {
  isTaskLifecycleAction, readChatSessionTarget, readRoutedNotificationSpec, readTaskNotificationSpec, RuntimeApiEndpoint, TASK_CONTINUE_MESSAGE,
  type ChatModeParam, type ChatSessionTarget, type RoutedNotificationPolicy,
  type createRuntimeApiClient, type SessionConversation, type SessionMessageAttachment,
} from '@aglit-ai/types';

type NotificationTargetData = Record<string, unknown>;
export type VerifiedMobileNotificationData = NotificationTargetData & Pick<ChatSessionTarget, 'deviceId'>;

export type NotificationChatTarget = ChatSessionTarget & {
  mode: ChatModeParam | null;
  audit: boolean;
  loginToken: string | null;
  approvalResourceId?: string;
};

type OpenPipelineAction = { kind: 'open_pipeline'; target: PipelineNavigationTarget & { deviceId: string; employeeId: string } };
type OpenTaskAction = { kind: 'open_task'; target: TaskNavigationTarget & { deviceId: string } };
type OpenChatAction = { kind: 'open'; target: NotificationChatTarget; followUp: string | null };
type ReplyChatAction = {
  kind: 'reply';
  target: NotificationChatTarget;
  text: string;
  question?: { requestId: string; questionId: string };
};
type ApprovalAction = ({ kind: 'approve' } | { kind: 'reject' }) & {
  target: ChatSessionTarget;
  toolExecutionId: string;
  reason: string;
};
type TodoAction =
  | { kind: 'add_todo'; target: ChatSessionTarget; text: string }
  | { kind: 'reopen_todo'; target: ChatSessionTarget; text: string; todoId: string };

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readClarificationSpecReplies(value: unknown): string[] | null {
  if (!isRecord(value) || Object.keys(value).length !== 4 || value.version !== 1 ||
      value.destination !== 'chat' || !Array.isArray(value.actions) || value.actions.length !== 1) return null;
  const action: unknown = value.actions[0];
  if (!isRecord(action) || Object.keys(action).length !== 2 || action.kind !== 'reply' || action.label !== 'Reply') return null;
  const choices = value.suggestedReplies;
  if (!Array.isArray(choices) || choices.length < 1 || choices.length > 4) return null;
  const replies: string[] = [];
  const unique = new Set<string>();
  for (const choice of choices) {
    if (typeof choice !== 'string' || !choice || choice.trim() !== choice ||
        /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(choice)) return null;
    try {
      if (encodeURIComponent(choice).replace(/%[0-9A-F]{2}/g, ' ').length > 48) return null;
    } catch {
      return null;
    }
    replies.push(choice);
    unique.add(choice.normalize('NFC'));
  }
  return unique.size === replies.length ? replies : null;
}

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

function routedNotificationPolicy(type: string | undefined, data: NotificationTargetData): RoutedNotificationPolicy | undefined {
  switch (type) {
    case 'agent_message':
    case 'session_completed':
    case 'session_error':
      return 'session';
    case 'todo_completed':
    case 'todo_cancelled':
      return 'todo';
    case 'tool_approval_required':
      return data.hasApprovalResource === true || data.hasApprovalResource === 'true' ? 'approvalResource' : 'approval';
    case 'task_updated':
      if (data.pipelineId !== undefined) return readNonEmptyString(data, 'sessionId') ? 'workflowWithSession' : 'workflow';
      return data.taskId === undefined ? 'session' : undefined;
  }
  return undefined;
}

/**
 * Decode selected actions once, after sender verification supplies the device ID.
 * Legacy links may complete a tap target or display options. Writes require
 * explicit identifiers from the signed payload.
 */
export function readMobileNotificationAction(
  data: VerifiedMobileNotificationData,
  actionIdentifier: string,
  userText?: unknown
): OpenPipelineAction | OpenTaskAction | OpenChatAction | ReplyChatAction | ApprovalAction | TodoAction | null {
  const type = readNonEmptyString(data, 'type');
  const text = typeof userText === 'string' ? userText.trim() : '';
  const scope = readChatSessionTarget(data);
  if (data.notificationSpec !== undefined && actionIdentifier !== 'view_notification' && actionIdentifier !== 'view_session') {
    const policy = routedNotificationPolicy(type, data);
    const kind = actionIdentifier === 'send_clarification' ? 'reply' : actionIdentifier;
    if (policy && !readRoutedNotificationSpec(data.notificationSpec, policy)?.actions.some(action => action.kind === kind)) {
      return null;
    }
  }

  if (actionIdentifier === 'open_approval_resource') {
    const approvalResourceId = readNonEmptyString(data, 'id');
    if (type !== 'tool_approval_required' || !scope || !approvalResourceId ||
        (data.hasApprovalResource !== true && data.hasApprovalResource !== 'true')) return null;
    return { kind: 'open', target: { ...scope, mode: 'chat', audit: false, loginToken: null, approvalResourceId }, followUp: null };
  }

  if (actionIdentifier === 'approve' || actionIdentifier === 'reject') {
    const toolExecutionId = readNonEmptyString(data, 'id');
    if (type !== 'tool_approval_required' || !scope || !toolExecutionId) return null;
    return {
      kind: actionIdentifier, target: scope, toolExecutionId,
      reason: actionIdentifier === 'approve' ? 'Approved from mobile notification' :
        text || 'Denied from mobile notification',
    };
  }

  if (actionIdentifier === 'add_todo' || actionIdentifier === 'reopen_todo') {
    const isTodoNotification = type === 'todo_completed' || type === 'todo_cancelled';
    const isTaskNotification = isTodoNotification || type === 'task_created' || type === 'task_updated' ||
      type === 'session_completed' || type === 'task_clarification_required' ||
      type === 'session_error' || type === 'agent_message';
    if (!text || !scope || !isTaskNotification) return null;
    if (actionIdentifier === 'add_todo') return { kind: 'add_todo', target: scope, text };
    const todoId = readNonEmptyString(data, 'todoId');
    return isTodoNotification && todoId ? { kind: 'reopen_todo', target: scope, text, todoId } : null;
  }

  if (isTaskLifecycleAction(actionIdentifier) || actionIdentifier === 'continue_task') {
    const taskId = readNonEmptyString(data, 'taskId');
    if ((type !== 'task_created' && type !== 'task_updated') || data.pipelineId !== undefined ||
        !taskId || !/^[A-Za-z0-9._:-]{1,200}$/.test(taskId)) return null;
    if (data.notificationSpec !== undefined && (!scope ||
        !readTaskNotificationSpec(data.notificationSpec)?.actions.some(action => action.kind === actionIdentifier))) {
      return null;
    }
    if (actionIdentifier === 'continue_task') {
      if (!scope) return null;
      return { kind: 'reply', target: { ...scope, mode: 'chat', audit: false, loginToken: null }, text: TASK_CONTINUE_MESSAGE };
    }
    return { kind: 'open_task', target: { deviceId: data.deviceId, taskId, action: actionIdentifier } };
  }

  const suggestion = /^reply_suggestion_([0-3])$/.exec(actionIdentifier);
  const isReply = actionIdentifier === 'reply' || actionIdentifier === 'send_clarification' || suggestion !== null;
  if (isReply && (!scope || (suggestion ? type !== 'task_clarification_required' : !text))) return null;
  if (!isReply && actionIdentifier !== 'view_notification' && actionIdentifier !== 'view_session') return null;

  if (!isReply && type === 'task_updated' && data.pipelineId !== undefined) {
    const pipelineId = readNonEmptyString(data, 'pipelineId');
    const runId = readNonEmptyString(data, 'pipelineRunId');
    const attemptId = readNonEmptyString(data, 'pipelineAttemptId');
    const employeeId = readNonEmptyString(data, 'employeeId');
    const identifier = (value: string | undefined): value is string =>
      Boolean(value && /^[A-Za-z0-9._:-]{1,200}$/.test(value));
    if (!identifier(pipelineId) || !identifier(runId) || !identifier(attemptId) ||
        !identifier(employeeId)) return null;
    return { kind: 'open_pipeline', target: { deviceId: data.deviceId, employeeId, pipelineId, runId, attemptId } };
  }

  const link = readNonEmptyString(data, 'deepLink');
  const parsed = link ? parseDeepLink(link) : null;
  const linkedChat = parsed?.type === 'session' ? parsed : null;
  const sessionId = readNonEmptyString(data, 'sessionId') ?? linkedChat?.sessionId;
  const targetScope = scope ?? readChatSessionTarget({
    deviceId: data.deviceId,
    employeeId: readNotificationEmployeeId(data, sessionId) ?? linkedChat?.employeeId ?? 'root-agent',
    sessionId,
  });
  if (!targetScope) {
    // Task updates without a chat (and Pipeline repairs) link to the task itself.
    const taskId = (parsed?.type === 'task' ? parsed.taskId : undefined) ?? readNonEmptyString(data, 'taskId');
    return !isReply && taskId && /^[A-Za-z0-9._:-]{1,200}$/.test(taskId)
      ? { kind: 'open_task', target: { deviceId: data.deviceId, taskId } }
      : null;
  }

  const sameChat = linkedChat?.sessionId === targetScope.sessionId &&
    linkedChat.employeeId === targetScope.employeeId &&
    (!linkedChat.deviceId || linkedChat.deviceId === targetScope.deviceId);
  const target = {
    ...targetScope,
    mode: sameChat ? linkedChat.mode : null,
    audit: shouldOpenProofAudit(data) || (sameChat && linkedChat.audit === true),
    loginToken: sameChat ? linkedChat.loginToken ?? null : null,
  };
  if (isReply) {
    if (type === 'task_clarification_required') {
      if (data.nativeQuestionRequiresChat === true || data.nativeQuestionRequiresChat === 'true') return null;
      const replies = readClarificationSpecReplies(data.notificationSpec);
      if (data.notificationSpec !== undefined && (data.clarificationReason === 'stalled' || !replies)) return null;
      const replyText = suggestion ? replies?.[Number(suggestion[1])] : text;
      const questionId = readNonEmptyString(data, 'nativeQuestionId');
      const requestId = readNonEmptyString(data, 'id');
      if (questionId && requestId && replyText) {
        return { kind: 'reply', target, text: replyText, question: { requestId, questionId } };
      }
      if (suggestion || data.clarificationReason !== 'stalled') return null;
    }
    return { kind: 'reply', target, text };
  }
  return { kind: 'open', target, followUp: sameChat ? linkedChat.followUp ?? null : null };
}

export function prepareMobileNotificationChatRequest(
  client: ReturnType<typeof createRuntimeApiClient>,
  action: ReplyChatAction | ApprovalAction
) {
  const { employeeId, deviceId, sessionId } = action.target;
  const options = { query: { deviceId } };
  if (action.kind === 'reply') {
    if (action.question) {
      const { requestId, questionId } = action.question;
      return client.prepare(RuntimeApiEndpoint.APPROVE_TOOL_PUBLIC, {
        employeeId, targetSessionId: sessionId, toolExecutionId: requestId,
        userInputAnswers: { [questionId]: { answers: [action.text] } },
      }, options);
    }
    return client.prepare(RuntimeApiEndpoint.PROVIDER_STREAM_PUBLIC, {
      employeeId, sessionId, query: action.text, message: action.text,
    }, options);
  }
  return client.prepare(
    action.kind === 'approve' ? RuntimeApiEndpoint.APPROVE_TOOL_PUBLIC : RuntimeApiEndpoint.REJECT_TOOL_PUBLIC,
    { employeeId, targetSessionId: sessionId, toolExecutionId: action.toolExecutionId, reason: action.reason },
    options
  );
}

export function wasMobileNotificationReplyAccepted(
  action: ReplyChatAction,
  value: { success?: boolean; error?: unknown; sessionId?: string;
    result?: { success?: boolean; alreadyResolved?: boolean; toolExecutionId?: string } } | null
): boolean {
  if (!value || value.success !== true || value.error) return false;
  if (action.question) {
    return value.result?.success === true && !value.result.alreadyResolved &&
      value.result.toolExecutionId === action.question.requestId;
  }
  return value.sessionId === action.target.sessionId;
}

/** Inline replies send without replacing the user's current chat or viewport. */
export async function dispatchMobileNotificationChatAction(
  action: OpenChatAction | ReplyChatAction,
  open: (target: NotificationChatTarget, followUp: string | null) => void,
  send: (reply: ReplyChatAction) => Promise<void>
): Promise<boolean> {
  if (action.kind === 'reply') {
    await send(action);
    return false;
  }
  open(action.target, action.followUp);
  return Boolean(action.followUp);
}

export function buildMobileNotificationSessionSnapshot(
  notificationData: NotificationTargetData | null | undefined,
  target: ChatSessionTarget,
  options: NotificationSessionSnapshotOptions = {}
): SessionConversation | null {
  if (!notificationData) {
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
