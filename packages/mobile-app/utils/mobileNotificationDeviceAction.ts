import {
  createRuntimeApiClient,
  RuntimeApiEndpoint,
  type ProviderStreamPublicInput,
} from '@aglit-ai/types';
import type { NativeNotificationDeviceOperation } from '@aglit-ai/public-api-client/browser-native-bootstrap';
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

export function parseMobileNotificationDeviceAction(input: unknown): NotificationAction {
  const fields = asRecord(input);
  const { type, id, operation, deviceId, scopeId, employeeId, sessionId, eventId, taskId, message, clientMessageId, attachments } = fields;
  if (type !== 'nativeNotificationDeviceAction' || !isId(id) || !isId(deviceId) ||
      !isId(scopeId) || !isId(employeeId)) throw invalidAction();
  const scope = { deviceId, scopeId, employeeId, requestId: id };
  if (operation === 'completeTask' && isId(taskId) && sessionId === undefined) return { ...scope, operation, taskId };
  if (!isId(sessionId)) throw invalidAction();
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
  const { operation, deviceId, scopeId, employeeId } = action;
  const client = createRuntimeApiClient({ baseUrl: getContext().runtimeBaseUrl, context: 'remote' });
  const query = { deviceId, employeeId };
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
    const conversation = asRecord(payload.conversation);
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
