import {
  createRuntimeApiClient,
  RuntimeApiEndpoint,
  type NativeUserInputAnswers,
  type ProviderStreamPublicInput,
} from '@aglit-ai/types';
import type { NativeNotificationChatOptions, NativeNotificationDeviceOperation } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from './verifiedMobileDeviceRequest';

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(value);
const invalidAction = () => Object.assign(new Error('Invalid notification action'), { status: 400 });

type NotificationAction = NativeNotificationDeviceOperation & {
  deviceId: string;
  scopeId: string;
  requestId: string;
};

function readAttachments(value: unknown): ProviderStreamPublicInput['attachments'] {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 24) throw invalidAction();
  let length = 0;
  return value.map(entry => {
    const attachment = asRecord(entry);
    const { name, mimeType, size, base64 } = attachment;
    if (typeof name !== 'string' || !name || name.length > 1024 ||
        typeof mimeType !== 'string' || !mimeType || mimeType.length > 256 ||
        typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0 || size > 10 * 1024 * 1024 ||
        typeof base64 !== 'string') throw invalidAction();
    length += base64.length;
    if (length > 32 * 1024 * 1024) throw invalidAction();
    const captureMetadata = Object.fromEntries(
      ['appId', 'appName', 'windowId', 'tabId', 'tabName', 'windowName', 'appIcon'].flatMap(field => {
        const text = attachment[field];
        return typeof text === 'string' && text.length <= (field === 'appIcon' ? 64 * 1024 : 1024)
          ? [[field, text]] : [];
      })
    );
    return { name, mimeType, size, base64, ...captureMetadata };
  });
}

function readChatOptions(input: unknown): NativeNotificationChatOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidAction();
  const options = asRecord(input);
  const { includeMessages, includeToolExecutions, messageLimit, messageOffset, messageCursor, historyHandoffId } = options;
  if (Object.keys(options).some(key =>
        !['includeMessages', 'includeToolExecutions', 'messageLimit', 'messageOffset', 'messageCursor', 'historyHandoffId'].includes(key)) ||
      (historyHandoffId !== undefined && (typeof historyHandoffId !== 'string' ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(historyHandoffId) ||
        includeMessages !== true || includeToolExecutions !== false)) ||
      (includeMessages !== undefined && typeof includeMessages !== 'boolean') ||
      (includeToolExecutions !== undefined && typeof includeToolExecutions !== 'boolean') ||
      (messageLimit !== undefined && (typeof messageLimit !== 'number' ||
        !Number.isSafeInteger(messageLimit) || messageLimit < 1 || messageLimit > 50)) ||
      (messageOffset !== undefined && (typeof messageOffset !== 'number' ||
        !Number.isSafeInteger(messageOffset) || messageOffset < 0)) ||
      (messageCursor !== undefined && (typeof messageCursor !== 'string' || !messageCursor || messageCursor.length > 4096))) {
    throw invalidAction();
  }
  return options as NativeNotificationChatOptions;
}

function readQuestionAnswers(input: unknown): NativeUserInputAnswers {
  const entries = Object.entries(asRecord(input));
  if (!entries.length || entries.length > 32) throw invalidAction();
  let totalLength = 0;
  return Object.fromEntries(entries.map(([id, value]) => {
    const record = asRecord(value);
    const answers = record.answers;
    if (!id.trim() || id.length > 256 || Object.keys(record).length !== 1 ||
        !Array.isArray(answers) || !answers.length || answers.length > 24 ||
        answers.some(answer => typeof answer !== 'string')) throw invalidAction();
    for (const answer of answers) {
      totalLength += answer.length;
      if (totalLength > 200_000) throw invalidAction();
    }
    return [id, { answers }];
  }));
}

export function parseMobileNotificationDeviceAction(input: unknown): NotificationAction {
  const fields = asRecord(input);
  const { type, id, operation, deviceId, scopeId, employeeId, sessionId, eventId, taskId,
    approvalId, action, reason, message, clientMessageId, attachments } = fields;
  if (type !== 'nativeNotificationDeviceAction' || !isId(id) || !isId(deviceId) ||
      !isId(scopeId)) throw invalidAction();
  const base = { deviceId, scopeId, requestId: id };
  const baseFields = ['type', 'id', 'operation', 'deviceId', 'scopeId'];
  const hasOnly = (...extra: string[]) => Object.keys(fields).every(key => baseFields.includes(key) || extra.includes(key));
  if (operation === 'attentionSnapshot' && hasOnly()) return { ...base, operation };
  if (!isId(employeeId)) throw invalidAction();
  const scope = { ...base, employeeId };
  if (operation === 'completeTask' && isId(taskId) && sessionId === undefined) return { ...scope, operation, taskId };
  if (!isId(sessionId)) throw invalidAction();
  if (operation === 'readReviewTask' && isId(taskId) && hasOnly('employeeId', 'sessionId', 'taskId'))
    return { ...scope, operation, sessionId, taskId };
  if (operation === 'readReviewTodos' && hasOnly('employeeId', 'sessionId'))
    return { ...scope, operation, sessionId };
  if (operation === 'listApprovals' && hasOnly('employeeId', 'sessionId')) return { ...scope, operation, sessionId };
  if (operation === 'readChat' && hasOnly('employeeId', 'sessionId', 'options')) {
    return { ...scope, operation, sessionId, options: readChatOptions(fields.options) };
  }
  if (operation === 'answerQuestion' && hasOnly('employeeId', 'sessionId', 'approvalId', 'answers') &&
      typeof approvalId === 'string' && approvalId.trim() && approvalId.length <= 512 && !/[\/\\\u0000]/.test(approvalId)) {
    return { ...scope, operation, sessionId, approvalId, answers: readQuestionAnswers(fields.answers) };
  }
  if (operation === 'decideApproval' && hasOnly('employeeId', 'sessionId', 'approvalId', 'action', 'reason') &&
      typeof approvalId === 'string' && approvalId.trim() && approvalId.length <= 512 &&
      (action === 'approve' || action === 'reject') &&
      (reason === undefined || (action === 'reject' && typeof reason === 'string' && reason.length <= 2000))) {
    return { ...scope, operation, sessionId, approvalId, action, ...(typeof reason === 'string' ? { reason } : {}) };
  }
  if (operation === 'chatMetadata') return { ...scope, operation, sessionId };
  if (operation === 'presentation' && isId(eventId) &&
      Object.keys(fields).every(key => ['type', 'id', 'operation', 'deviceId', 'scopeId', 'employeeId', 'sessionId', 'eventId'].includes(key))) {
    return { ...scope, operation, sessionId, eventId };
  }
  if (operation === 'sendMessage' && isId(clientMessageId) && typeof message === 'string' && message.length <= 200_000) {
    const files = readAttachments(attachments);
    if (message.trim() || files?.length) return { ...scope, operation, sessionId, message, clientMessageId, attachments: files };
  }
  throw invalidAction();
}

export async function executeMobileNotificationDeviceAction(
  action: NotificationAction, getContext: () => NativeDeviceAssetContext
): Promise<Record<string, unknown>> {
  const { operation, deviceId, scopeId } = action;
  const client = createRuntimeApiClient({ baseUrl: getContext().runtimeBaseUrl, context: 'remote' });
  if (operation === 'attentionSnapshot') {
    let snapshot: Record<string, unknown> | undefined;
    await performVerifiedMobileDeviceRequest(scopeId, deviceId, {
      method: 'GET', timeoutMs: 8_000,
      path: client.url(RuntimeApiEndpoint.ACTIVE_CHATS_STREAM, {}, { query: { deviceId, todoAttention: true } }),
    }, getContext, undefined, value => {
      // The authenticated SSE encoder puts the sessions frame in event.data.
      // Older peers delivered the frame directly. Unwrap only the known version,
      // after channel verification, and still require one complete snapshot.
      const event = asRecord(value);
      const frame = '_aglitSse' in event
        ? asRecord(event._aglitSse === 2 ? event.data : undefined)
        : event;
      if (snapshot || frame.type !== 'sessions' || !Array.isArray(frame.sessions) ||
          JSON.stringify(frame).length > 2 * 1024 * 1024) throw invalidAction();
      snapshot = frame;
    });
    if (!snapshot) throw Object.assign(new Error('Notification snapshot unavailable'), { status: 502 });
    return snapshot;
  }
  const { employeeId } = action;
  const query = { deviceId, employeeId };
  if (operation === 'readReviewTask' || operation === 'readReviewTodos') {
    // Construct both requests here. Never forward arbitrary tool names, input,
    // persistence or authorization flags from the phone's WebView.
    const { sessionId } = action;
    const task = operation === 'readReviewTask';
    return performVerifiedMobileDeviceRequest(scopeId, deviceId, {
      method: 'POST', sessionId, timeoutMs: 8_000,
      path: client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, { query }),
      body: {
        jsonrpc: '2.0', id: action.requestId, method: 'tools/call',
        params: { name: task ? 'p1_task' : 'p1_todo', arguments: {
          ...(task ? { action: 'get', taskId: action.taskId } : { action: 'view' }),
          __userInitiated: true, x_aglit_ai_tool_reason: 'Verify the notification task and checklist',
        } },
        context: { employeeId, sessionId, userHidden: true },
        _meta: { sessionId, conversationSessionId: sessionId, source: 'user', stream: false, persistExecution: false },
      },
    }, getContext);
  }
  if (operation === 'listApprovals' || operation === 'decideApproval') {
    const { sessionId } = action;
    return operation === 'listApprovals'
      ? performVerifiedMobileDeviceRequest(scopeId, deviceId, {
          method: 'GET', sessionId, timeoutMs: 8_000,
          path: client.url(RuntimeApiEndpoint.LIST_APPROVAL_OVERSIGHT, { sessionId }, { query }),
        }, getContext)
      : performVerifiedMobileDeviceRequest(scopeId, deviceId, {
          method: 'POST', sessionId,
          path: client.url(RuntimeApiEndpoint.DECIDE_APPROVAL_OVERSIGHT, { sessionId }, { query }),
          body: { id: action.approvalId, action: action.action, ...(action.reason ? { reason: action.reason } : {}) },
        }, getContext);
  }
  if (operation === 'readChat') {
    const { sessionId, options } = action;
    const payload = await performVerifiedMobileDeviceRequest(scopeId, deviceId, {
      method: 'GET', sessionId, timeoutMs: 8_000,
      path: client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId }, { query: {
        ...query, ...options, includeFullToolData: false,
        ...(options.historyHandoffId ? { compactHistory: true } : {}),
        includeToolExecutions: options.includeToolExecutions === true,
        toolExecutionLimit: 1, messageLimit: options.messageLimit ?? 20,
      } }),
    }, getContext);
    const conversation = asRecord(payload.conversation ?? payload.chat);
    const context = asRecord(conversation.sessionContext);
    if (payload.success === false || conversation.id !== sessionId || conversation.employeeId !== employeeId ||
        context.deviceId !== deviceId || (options.historyHandoffId && context.historyHandoffId !== options.historyHandoffId)) {
      throw Object.assign(new Error('Notification chat unavailable'), { status: 404 });
    }
    return { success: true, conversation };
  }
  if (operation === 'answerQuestion') {
    return performVerifiedMobileDeviceRequest(scopeId, deviceId, {
      method: 'POST', sessionId: action.sessionId,
      path: client.url(RuntimeApiEndpoint.APPROVE_TOOL_PUBLIC, { toolExecutionId: action.approvalId }, { query }),
      body: { employeeId, targetSessionId: action.sessionId, userInputAnswers: action.answers },
    }, getContext);
  }
  if (operation === 'presentation') {
    const { sessionId, eventId } = action;
    return performVerifiedMobileDeviceRequest(scopeId, deviceId, {
      method: 'GET', sessionId, timeoutMs: 8_000,
      path: client.url(RuntimeApiEndpoint.GET_CHAT_NOTIFICATION_PRESENTATION, { sessionId, eventId }, { query }),
    }, getContext);
  }
  if (operation === 'chatMetadata') {
    const { sessionId } = action;
    const payload = await performVerifiedMobileDeviceRequest(scopeId, deviceId, {
      method: 'GET', sessionId, timeoutMs: 8_000,
      path: client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId }, {
        query: { ...query, includeMessages: false, includeToolExecutions: false },
      }),
    }, getContext);
    const conversation = asRecord(payload.conversation ?? payload.chat);
    if (payload.success === false || conversation.id !== sessionId) {
      throw Object.assign(new Error('Notification chat unavailable'), { status: 404 });
    }
    const config = asRecord(conversation.sessionContext);
    const provider = asRecord(config.providerSettings);
    return { success: true, conversation: {
      id: sessionId, agentName: conversation.agentName, startTime: conversation.startTime, lastActivity: conversation.lastActivity,
      sessionContext: { reasoningEffortOverride: config.reasoningEffortOverride,
        providerSettings: { chatModel: provider.chatModel, reasoningEffort: provider.reasoningEffort } },
    } };
  }
  if (operation === 'sendMessage') {
    const { sessionId } = action;
    const payload = await performVerifiedMobileDeviceRequest(scopeId, deviceId, {
      method: 'POST', sessionId,
      path: client.url(RuntimeApiEndpoint.PROVIDER_STREAM_PUBLIC, {}, { query }),
      body: { employeeId, sessionId, message: action.message, query: action.message,
        queuedMessageId: action.clientMessageId, attachments: action.attachments },
    }, getContext);
    if (payload.success !== true || payload.sessionId !== sessionId) throw new Error('The message could not be confirmed.');
    return payload;
  }
  // The task is completed by the operator. A caller session would make the
  // scheduler treat it as self-completion by the task's running employee.
  return performVerifiedMobileDeviceRequest(scopeId, deviceId, {
    method: 'POST',
    path: client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, { query }),
    body: {
      jsonrpc: '2.0', id: action.requestId, method: 'tools/call',
      params: { name: 'p1_task', arguments: { action: 'update', taskId: action.taskId,
        status: 'completed', resolution: 'completed', resolutionNote: 'Accepted after human review.',
        __userInitiated: true, x_aglit_ai_tool_reason: 'Mark task complete from Notifications' } },
      context: { employeeId, userHidden: true },
      _meta: { source: 'user', stream: false, persistExecution: true },
    },
  }, getContext);
}
