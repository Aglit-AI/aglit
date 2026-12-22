import schema from '@aglit-ai/types/schema/mobile-native-device-asset-read.schema.json';
import recentSchema from '@aglit-ai/types/schema/mobile-native-device-recent-chats.schema.json';
import { parseSessionAssetReference, privateAssetRequest, createRuntimeApiClient, deviceSettingsAccess, REMOTE_ACCESS_API_PREFIX, RuntimeApiEndpoint } from '@aglit-ai/types';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from './verifiedMobileDeviceRequest';
export type { NativeDeviceAssetContext } from './verifiedMobileDeviceRequest';
const denied = (message: string, status = 403) => Object.assign(new Error(message), { status });

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(value);

export function parseMobileNativeTaskCancel(input: unknown) {
  const value = record(input);
  const body = record(value.body);
  const params = record(body.params);
  const args = record(params.arguments);
  const context = record(body.context);
  const meta = record(body._meta);
  const resolution = args.resolution;
  if (value.type !== 'nativeDeviceTaskCancel' || !identifier(value.deviceId) || !identifier(value.scopeId) ||
      !identifier(body.id) || body.jsonrpc !== '2.0' || body.method !== 'tools/call' ||
      params.name !== 'p1_task' || args.action !== 'cancel' || !identifier(args.taskId) ||
      !identifier(context.sessionId) || args.complete_session_id !== context.sessionId ||
      meta.sessionId !== context.sessionId || meta.conversationSessionId !== context.sessionId ||
      meta.source !== 'user' || args.__userInitiated !== true ||
      (resolution !== undefined && resolution !== 'cancelled' && resolution !== 'duplicate' && resolution !== 'wont_do') ||
      Object.keys(args).some(key => !['action', 'taskId', 'complete_session_id', 'resolution', 'x_aglit_ai_tool_reason', '__userInitiated'].includes(key))) {
    throw denied('invalid_device_task_cancel', 400);
  }
  return { deviceId: value.deviceId, scopeId: value.scopeId, body: {
    jsonrpc: '2.0', id: body.id, method: 'tools/call',
    params: { name: 'p1_task', arguments: { action: 'cancel', taskId: args.taskId,
      complete_session_id: context.sessionId, __userInitiated: true,
      ...(resolution !== undefined ? { resolution } : {}),
      x_aglit_ai_tool_reason: 'Cancel the task the person chose to cancel' } },
    context: { sessionId: context.sessionId, userHidden: false },
    _meta: { source: 'user', stream: false, persistExecution: true,
      sessionId: context.sessionId, conversationSessionId: context.sessionId },
  } };
}

export async function cancelMobileNativeDeviceTask(input: ReturnType<typeof parseMobileNativeTaskCancel>,
  getContext: () => NativeDeviceAssetContext) {
  const context = getContext();
  const client = createRuntimeApiClient({ baseUrl: context.runtimeBaseUrl, context: 'remote' });
  return performVerifiedMobileDeviceRequest(input.scopeId, input.deviceId, {
    method: 'POST', path: client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, { query: { deviceId: input.deviceId } }),
    body: input.body,
  }, getContext);
}

const TASK_LIST_STRINGS = ['range_start', 'range_end', 'kind', 'category', 'parent_task_id', 'origin_session_id', 'search', 'cursor'];

/** Read-only task list for another verified device; a strict allowlist, never a general tool proxy. */
export function parseMobileNativeTaskList(input: unknown) {
  const value = record(input);
  const body = record(value.body);
  const params = record(body.params);
  const args = record(params.arguments);
  const context = record(body.context);
  const sessionId = context.sessionId;
  const allowed = ['action', 'prioritize_actionable', 'limit', 'date_field', 'x_aglit_ai_tool_reason', '__userInitiated', ...TASK_LIST_STRINGS];
  if (value.type !== 'nativeDeviceTaskList' || !identifier(value.deviceId) || !identifier(value.scopeId) ||
      Object.keys(value).some(key => !['type', 'id', 'scopeId', 'deviceId', 'body'].includes(key)) ||
      !identifier(body.id) || body.jsonrpc !== '2.0' || body.method !== 'tools/call' ||
      params.name !== 'p1_task' || args.action !== 'list' ||
      Object.keys(args).some(key => !allowed.includes(key)) ||
      (args.prioritize_actionable !== undefined && typeof args.prioritize_actionable !== 'boolean') ||
      (args.limit !== undefined && (!Number.isInteger(args.limit) || (args.limit as number) < 1 || (args.limit as number) > 100)) ||
      (args.date_field !== undefined && !['activity', 'created', 'updated'].includes(args.date_field as string)) ||
      TASK_LIST_STRINGS.some(key => args[key] !== undefined && (typeof args[key] !== 'string' || (args[key] as string).length > 1024)) ||
      (sessionId !== undefined && sessionId !== null && !identifier(sessionId)) ||
      (context.employeeId !== undefined && !identifier(context.employeeId))) {
    throw denied('invalid_device_task_list', 400);
  }
  const list: Record<string, unknown> = { action: 'list' };
  for (const key of ['prioritize_actionable', 'limit', 'date_field', ...TASK_LIST_STRINGS])
    if (args[key] !== undefined) list[key] = args[key];
  const session = typeof sessionId === 'string' ? sessionId : undefined;
  return { deviceId: value.deviceId, scopeId: value.scopeId, body: {
    jsonrpc: '2.0', id: body.id, method: 'tools/call',
    params: { name: 'p1_task', arguments: { ...list, __userInitiated: args.__userInitiated === true,
      x_aglit_ai_tool_reason: 'List tasks from Console' } },
    context: { sessionId: session, ...(context.employeeId ? { employeeId: context.employeeId } : {}), userHidden: true },
    _meta: { source: 'user', stream: false, persistExecution: false, sessionId: session, conversationSessionId: session },
  } };
}

export async function listMobileNativeDeviceTasks(input: ReturnType<typeof parseMobileNativeTaskList>,
  getContext: () => NativeDeviceAssetContext) {
  const context = getContext();
  const client = createRuntimeApiClient({ baseUrl: context.runtimeBaseUrl, context: 'remote' });
  return performVerifiedMobileDeviceRequest(input.scopeId, input.deviceId, {
    method: 'POST', path: client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, { query: { deviceId: input.deviceId } }),
    body: input.body,
  }, getContext);
}

/** Employee Settings on another verified device; only the closed list in deviceSettingsAccess, never a general proxy. */
export function parseMobileNativeDeviceSettings(input: unknown) {
  const value = record(input);
  const { deviceId, scopeId, method, path, teamId } = value;
  if (value.type !== 'nativeDeviceSettings' || !identifier(deviceId) || !identifier(scopeId) ||
      Object.keys(value).some(key => !['type', 'id', 'scopeId', 'deviceId', 'method', 'path', 'teamId', 'body'].includes(key)) ||
      typeof method !== 'string' || typeof path !== 'string' || (teamId !== undefined && typeof teamId !== 'string') ||
      !deviceSettingsAccess({ method, path, teamId, body: value.body })) {
    throw denied('invalid_device_settings_request', 400);
  }
  let body = value.body;
  if (path === '/tools/execute') {
    const call = record(body);
    const params = record(call.params);
    const context = record(call.context);
    if (!identifier(call.id) || (context.employeeId !== undefined && !identifier(context.employeeId)))
      throw denied('invalid_device_settings_request', 400);
    body = {
      jsonrpc: '2.0', id: call.id, method: 'tools/call',
      params: { name: params.name, arguments: params.arguments },
      context: { ...(context.employeeId ? { employeeId: context.employeeId } : {}), userHidden: context.userHidden !== false },
      _meta: { source: 'user', stream: false, persistExecution: record(call._meta).persistExecution === true },
    };
  }
  return { deviceId, scopeId, method: method as 'GET' | 'POST' | 'PUT' | 'DELETE', body,
    read: deviceSettingsAccess({ method, path, teamId, body }) === 'read',
    path: `${REMOTE_ACCESS_API_PREFIX}${path}?deviceId=${encodeURIComponent(deviceId)}${teamId ? `&teamId=${encodeURIComponent(teamId)}` : ''}` };
}

export async function requestMobileNativeDeviceSettings(input: ReturnType<typeof parseMobileNativeDeviceSettings>,
  getContext: () => NativeDeviceAssetContext) {
  return performVerifiedMobileDeviceRequest(input.scopeId, input.deviceId,
    { method: input.method, path: input.path, body: input.body, timeoutMs: 60000 }, getContext);
}

/** This capability reads authorized images; it never exposes keys or a general HTTP proxy. */
export async function readMobileNativeDeviceRequest(
  input: unknown,
  getContext: () => NativeDeviceAssetContext
): Promise<unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw denied('invalid_asset_request', 400);
  const value = input as Record<string, unknown>;
  const contract = value.type === recentSchema.properties.type.const ? recentSchema : schema;
  const isRecent = contract === recentSchema;
  if (Object.keys(value).some(key => !Object.prototype.hasOwnProperty.call(contract.properties, key)) ||
      contract.required.some(key => !Object.prototype.hasOwnProperty.call(value, key))) throw denied('invalid_asset_request', 400);
  for (const [key, definition] of Object.entries(contract.properties)) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    const rules = definition as { type?: string; const?: string; pattern?: string; minLength?: number; maxLength?: number; minimum?: number; maximum?: number };
    const entry = value[key];
    if (rules.type === 'integer') {
      if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < rules.minimum! || entry > rules.maximum!) throw denied('invalid_asset_request', 400);
      continue;
    }
    if (rules.type === 'boolean') {
      if (typeof entry !== 'boolean') throw denied('invalid_asset_request', 400);
      continue;
    }
    if (typeof entry !== 'string' || (rules.const && entry !== rules.const) ||
        (rules.minLength && entry.length < rules.minLength) ||
        (rules.maxLength && entry.length > rules.maxLength) ||
        (rules.pattern && !new RegExp(rules.pattern).test(entry))) throw denied('invalid_asset_request', 400);
  }
  const deviceId = value.deviceId as string;
  const context = getContext();
  let request: { method: 'GET' | 'POST'; path: string; body?: unknown };
  if (isRecent) {
    const client = createRuntimeApiClient({ baseUrl: context.runtimeBaseUrl, context: 'remote' });
    request = { method: 'GET', path: client.url(RuntimeApiEndpoint.LIST_CHATS, {}, { query: {
      deviceId, limit: value.limit as number, offset: value.offset as number,
      ...(value.employeeId ? { employeeId: value.employeeId as string } : {}),
      ...(value.includeHidden !== undefined ? { includeHidden: value.includeHidden as boolean } : {}),
      ...(value.remoteAuthUserEmail ? { remoteAuthUserEmail: value.remoteAuthUserEmail as string } : {}),
    } }) };
  } else {
    const path = value.path as string;
    const url = new URL(path, context.runtimeBaseUrl);
    const keys: string[] = [];
    url.searchParams.forEach((_value, name) => keys.push(name));
    const employeeId = url.searchParams.get('employeeId');
    const reference = parseSessionAssetReference(path.slice('/remote-access/api'.length));
    const desktopPreview = reference.sessionId === 'device-latest-frame';
    if (url.origin !== new URL(context.runtimeBaseUrl).origin || url.hash ||
        url.searchParams.get('deviceId') !== deviceId ||
        new Set(keys).size !== keys.length ||
        (employeeId !== null && (!identifier(employeeId) || employeeId !== reference.employeeId)) ||
        keys.some(key =>
          !['deviceId', 'employeeId', 'workspaceId', 'devicePreviewVersion', 't', 'captureMode'].includes(key)) ||
        (url.searchParams.has('captureMode') && url.searchParams.get('captureMode') !== 'cached') ||
        (desktopPreview && (reference.assetPath.join('/') !== 'desktop/latest.png' ||
          (reference.employeeId && reference.employeeId !== 'root-agent')))) throw denied('invalid_asset_request', 400);
    const assetRequest = privateAssetRequest('GET', path);
    if (assetRequest.method !== 'POST' || !assetRequest.path.startsWith('/remote-access/api/assets/read?') ||
        !/\.(?:png|jpe?g|webp|gif)$/i.test(url.pathname)) throw denied('invalid_asset_request', 400);
    request = { ...assetRequest, method: 'POST' };
  }
  const payload = await performVerifiedMobileDeviceRequest(value.scopeId as string, deviceId, request, getContext);
  if (isRecent) return payload;
  if (!payload || payload._binary !== true || payload.encoding !== 'base64' ||
      typeof payload.data !== 'string' || payload.data.length > 5592408 ||
      payload.data.length === 0 || payload.data.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.data) ||
      !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(payload.contentType))) {
    throw denied('authenticated_image_required');
  }
  return { dataBase64: payload.data, contentType: payload.contentType as string };
}
