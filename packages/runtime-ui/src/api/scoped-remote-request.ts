import { nativeWorkspaceAvailable, nativeWorkspaceResponse } from './native-workspace-transport';
import { nativeWorkspaceRequestScope } from '../stores/nativeWorkspaceStore';
import { rememberWarmChatRead, warmChatReadInvalidation, clearWarmChatReads, revokeWarmChatRead } from '../utils/warmChatRead';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { getRemotePublicApiAuthHeaders, getRemoteUserEmail } from '../config/api-auth-storage';
import { getRemoteDeviceId } from '../config/api';
import { localDeviceId } from './local-device-transport';
import { getRemoteRuntime } from '../config/remote-runtime';
import { bindScopedRemoteDevicePath, createScopedRemoteTransport, waitForScopedRequest } from './scoped-remote-transport';

const transport = createScopedRemoteTransport({
  getRemotePublicApiAuthHeaders, getRemoteUserEmail,
  getScopeEpoch: () => useRemoteScopeStore.getState().cacheEpoch,
  rememberWarmChatRead, warmChatReadInvalidation, clearWarmChatReads, revokeWarmChatRead,
});

export const getTeamApprovalKeys = transport.getTeamApprovalKeys;
export const rememberVerifiedTeamConnection = transport.rememberVerifiedTeamConnection;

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

export const requestScopedRemoteJson: typeof transport.requestScopedRemoteJson = async (
  scope, path, method, body, options
) => {
  const native = nativeWorkspaceRequestScope(options?.signal);
  if (native && nativeWorkspaceAvailable()) {
    const response = await nativeWorkspaceResponse(scope.deviceId, method, path, body, { signal: native.signal });
    if (!response.ok) throw Object.assign(Error('Native peer request failed (' + response.status + ')'), { status: response.status });
    return response.status === 204 ? undefined : response.json();
  }
  const assertCurrent = selectedConnection(scope.deviceId);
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
