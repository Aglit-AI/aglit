import { nativeWorkspaceAvailable, nativeWorkspaceResponse } from './native-workspace-transport';
import { nativeWorkspaceRequestScope } from '../stores/nativeWorkspaceStore';
import { rememberWarmChatRead, warmChatReadInvalidation, clearWarmChatReads, revokeWarmChatRead } from '../utils/warmChatRead';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { getRemotePublicApiAuthHeaders, getRemoteUserEmail } from '../config/api-auth-storage';
import { getRemoteDeviceId } from '../config/api';
import { localDeviceId } from './local-device-transport';
import { getRemoteRuntime } from '../config/remote-runtime';
import { bindScopedRemoteDevicePath, createScopedRemoteTransport, waitForScopedRequest } from './scoped-remote-transport';
import { loadRegisteredDeviceFingerprint } from '../stores/remoteDeviceInventory';
import {
  hasNativeDeviceReads, hasNativeDeviceTaskCancel, hasNativeDeviceTaskList, hasNativeNotificationDeviceActions, isNativeRemoteSessionContext,
  requestNativeDeviceSettings, requestNativeDeviceTaskCancel, requestNativeDeviceTaskList, requestNativeNotificationDeviceAction,
  type NativeNotificationDeviceOperation,
} from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { buildRuntimeApiPath, deviceSettingsAccess, REMOTE_ACCESS_API_PREFIX, RuntimeApiEndpoint } from '@aglit-ai/types';

const transport = createScopedRemoteTransport({
  getRemotePublicApiAuthHeaders, getRemoteUserEmail,
  getScopeEpoch: () => useRemoteScopeStore.getState().cacheEpoch,
  loadRegisteredDeviceFingerprint,
  rememberWarmChatRead, warmChatReadInvalidation, clearWarmChatReads, revokeWarmChatRead,
});

export const desktopConnectionGeneration = transport.desktopConnectionGeneration;
export const getTeamApprovalKeys = transport.getTeamApprovalKeys;
export const rememberVerifiedTeamConnection = transport.rememberVerifiedTeamConnection;
export const pairWithoutCode = transport.pairWithoutCode;

function selectedConnection(deviceId: string): (() => void) | null {
  const account = getRemoteUserEmail()?.trim().toLowerCase();
  // Selected-device requests belong to the main connection even while it is
  // authenticating. Its runtime API enforces encryption and raises the existing
  // pairing UI; a second transport would create an unrelated native challenge.
  const currentDevice = localDeviceId() === deviceId ? localDeviceId : getRemoteDeviceId;
  if (!account || !getRemoteRuntime().enabled || currentDevice() !== deviceId) return null;
  const epoch = useRemoteScopeStore.getState().cacheEpoch;
  return () => {
    if (getRemoteUserEmail()?.trim().toLowerCase() !== account ||
        !getRemoteRuntime().enabled || currentDevice() !== deviceId ||
        useRemoteScopeStore.getState().cacheEpoch !== epoch) {
      throw new Error('Verified remote device scope changed');
    }
  };
}

function getNativeNotificationOperation(
  target: URL, method: string, body: unknown, sessionId: string | undefined,
): NativeNotificationDeviceOperation | null {
  if (method !== 'POST' || !body || typeof body !== 'object' ||
      target.origin !== window.location.origin || target.hash) return null;

  if (target.pathname === buildRuntimeApiPath(RuntimeApiEndpoint.PROVIDER_STREAM_PUBLIC, {}, 'remote')) {
    const send = body as { employeeId?: string; sessionId?: string; message?: string; query?: string; queuedMessageId?: string; attachments?: unknown[] };
    const keys = ['employeeId', 'sessionId', 'message', 'query', 'queuedMessageId', 'attachments'];
    if (sessionId && send.sessionId === sessionId && send.employeeId && send.queuedMessageId &&
        typeof send.message === 'string' && send.query === send.message && Object.keys(send).every(key => keys.includes(key))) {
      return { operation: 'sendMessage', employeeId: send.employeeId, sessionId,
        message: send.message, clientMessageId: send.queuedMessageId, attachments: send.attachments };
    }
  }
  if (target.pathname === buildRuntimeApiPath(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, 'remote')) {
    const task = body as { params?: { name?: string; arguments?: Record<string, unknown> };
      context?: { employeeId?: string; sessionId?: string }; _meta?: { source?: string } };
    const args = task.params?.arguments;
    const keys = ['action', 'taskId', 'status', 'resolution', 'resolutionNote', 'x_aglit_ai_tool_reason', '__userInitiated'];
    if (task.params?.name === 'p1_task' && task.context?.employeeId && !task.context.sessionId &&
        task._meta?.source === 'user' && args?.__userInitiated === true && args.action === 'update' &&
        args.status === 'completed' && args.resolution === 'completed' && args.resolutionNote === 'Accepted after human review.' &&
        typeof args.taskId === 'string' && Object.keys(args).every(key => keys.includes(key))) {
      return { operation: 'completeTask', employeeId: task.context.employeeId, taskId: args.taskId };
    }
  }
  return null;
}

/** Employee Settings calls for another computer, or null for any other request. */
function getNativeSettingsRequest(target: URL, method: string, body: unknown) {
  if (target.origin !== window.location.origin || target.hash ||
      [...target.searchParams.keys()].some(key => key !== 'deviceId' && key !== 'teamId')) return null;
  const path = target.pathname.startsWith(`${REMOTE_ACCESS_API_PREFIX}/`)
    ? target.pathname.slice(REMOTE_ACCESS_API_PREFIX.length) : target.pathname;
  const request = { method, path, body, teamId: target.searchParams.get('teamId') ?? undefined };
  const access = deviceSettingsAccess(request);
  return access && { request, access };
}

export const requestScopedRemoteJson: typeof transport.requestScopedRemoteJson = async (
  scope, path, method, body, options
) => {
  const native = nativeWorkspaceRequestScope(options?.signal);
  if (native && nativeWorkspaceAvailable()) {
    const response = await nativeWorkspaceResponse(scope.deviceId, method, path, body, { signal: native.signal });
    if (!response.ok) throw Object.assign(Error('Native peer request failed (' + response.status + ')'), { status: response.status });
    return response.status === 204 ? undefined : response.json();
  }
  const request = body as { params?: { name?: string; arguments?: { action?: string; complete_session_id?: string } } } | undefined;
  if (method === 'POST' && request?.params?.name === 'p1_task' &&
      request.params.arguments?.action === 'cancel' && request.params.arguments.complete_session_id &&
      isNativeRemoteSessionContext() && (hasNativeDeviceTaskCancel() || !selectedConnection(scope.deviceId))) {
    const target = new URL(bindScopedRemoteDevicePath(scope.deviceId, path, body, options?.headers), window.location.origin);
    if (target.origin === window.location.origin && !target.hash &&
        target.pathname === buildRuntimeApiPath(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, 'remote')) {
      return requestNativeDeviceTaskCancel({ deviceId: scope.deviceId, body, signal: options?.signal });
    }
  }
  // Other verified devices' task lists use the native-held device session; the
  // WebView never opens its own scoped connection.
  if (method === 'POST' && request?.params?.name === 'p1_task' && request.params.arguments?.action === 'list' &&
      isNativeRemoteSessionContext() && hasNativeDeviceTaskList() && !selectedConnection(scope.deviceId)) {
    const target = new URL(bindScopedRemoteDevicePath(scope.deviceId, path, body, options?.headers), window.location.origin);
    if (target.origin === window.location.origin && !target.hash &&
        target.pathname === buildRuntimeApiPath(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, 'remote')) {
      return requestNativeDeviceTaskList({ deviceId: scope.deviceId, body, signal: options?.signal });
    }
  }
  const assertCurrent = selectedConnection(scope.deviceId);
  if (isNativeRemoteSessionContext() && (!assertCurrent || hasNativeNotificationDeviceActions())) {
    const target = new URL(bindScopedRemoteDevicePath(scope.deviceId, path, body, options?.headers), window.location.origin);
    const operation = getNativeNotificationOperation(target, method, body, options?.sessionId);
    const settings = assertCurrent || !hasNativeDeviceReads() ? null : getNativeSettingsRequest(target, method, body);
    const timeout = options?.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined;
    const signal = options?.signal && timeout ? AbortSignal.any([options.signal, timeout]) : options?.signal ?? timeout;
    // The native app owns the verified device session for operator completions,
    // even when the selected employee is still changing in the WebView.
    if (operation && (!assertCurrent || operation.operation === 'completeTask'))
      return requestNativeNotificationDeviceAction({ deviceId: scope.deviceId, signal }, operation);
    // Another computer's settings open without changing the selected computer.
    if (settings) return requestNativeDeviceSettings({ deviceId: scope.deviceId, signal }, settings.request, settings.access);
  }
  if (!assertCurrent) return transport.requestScopedRemoteJson(scope, path, method, body, options);
  path = bindScopedRemoteDevicePath(scope.deviceId, path, body, options?.headers);
  const { runtimeAPI } = await import('./runtime-api');
  assertCurrent();
  const { protectedChatRead, signal: callerSignal, timeoutMs, ...requestOptions } = options ?? {};
  const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  const signal = callerSignal && timeout ? AbortSignal.any([callerSignal, timeout]) : callerSignal ?? timeout;
  const result = await waitForScopedRequest(runtimeAPI.fetchJson(method, path, body, {
    ...requestOptions,
    signal,
    ...(protectedChatRead ? {
      protectedChatRead: { ...protectedChatRead, deviceId: scope.deviceId },
    } : {}),
  }), signal);
  assertCurrent();
  return result;
};

export const requestScopedRemoteRaw: typeof transport.requestScopedRemoteRaw = async (
  scope, path, options
) => {
  const native = nativeWorkspaceRequestScope(options?.signal);
  if (native && nativeWorkspaceAvailable()) return nativeWorkspaceResponse(scope.deviceId, options?.method ?? 'GET', path, options?.body, {
    signal: native.signal, stream: Object.entries(options?.headers ?? {}).some(([key, value]) => key.toLowerCase() === 'accept' && String(value).includes('text/event-stream')),
  });
  const assertCurrent = selectedConnection(scope.deviceId);
  if (!assertCurrent) return transport.requestScopedRemoteRaw(scope, path, options);
  path = bindScopedRemoteDevicePath(scope.deviceId, path, options?.body, options?.headers);
  const { runtimeAPI } = await import('./runtime-api');
  assertCurrent();
  const { protectedChatRead, ...requestOptions } = options ?? {};
  const result = await runtimeAPI.fetchRaw(options?.method ?? 'GET', path, options?.body, {
    ...requestOptions,
    ...(protectedChatRead ? {
      protectedChatRead: { ...protectedChatRead, deviceId: scope.deviceId },
    } : {}),
  });
  assertCurrent();
  return result;
};
