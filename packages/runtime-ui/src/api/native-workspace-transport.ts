import { matchRoute, privateAssetRequest, RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types';
import { isCustomerHostGuestView, customerHostResponse } from './customer-host-transport';
import { isElectronDesktopContext } from '../config/app-execution-context';
import { isMobileNativeRuntimeView } from './private-native-runtime';

export const nativeWorkspaceAvailable = () => !isMobileNativeRuntimeView() &&
  (isCustomerHostGuestView() || isElectronDesktopContext());

/** Original native account transport. No account tokens or private channel keys
 * enter the renderer. The destination authorizes the canonical operation. */
export async function nativeWorkspaceResponse(deviceId: string, method: string, path: string, body?: unknown,
  options: { signal?: AbortSignal; stream?: boolean } = {}): Promise<Response> {
  if (!nativeWorkspaceAvailable()) throw Error('Native workspace transport unavailable');
  options.signal?.throwIfAborted();
  ({ method, path, body } = privateAssetRequest(method.toUpperCase(), path, body));
  const target = new URL(path, 'http://native-workspace.invalid');
  if (!path.startsWith('/') || target.origin !== 'http://native-workspace.invalid' || target.hash)
    throw Error('Canonical native workspace route required');
  const pathname = target.pathname.replace(/^\/(?:remote-access\/)?api\//, '/');
  const matched = matchRoute(method.toUpperCase(), pathname);
  if (!matched) throw Error('Canonical native workspace operation unavailable');
  const route = RUNTIME_API_ROUTE_DEFS[matched.operationId];
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(target.searchParams.keys())) {
    const values = target.searchParams.getAll(key);
    if (key === 'deviceId') {
      if (values.length !== 1 || values[0] !== deviceId) throw Error('Native target device changed');
      if (!route.queryParams.includes(key)) continue;
    }
    query[key] = values.length === 1 ? values[0] : values;
  }
  const request = { target_device_id: deviceId, operation: { operationId: matched.operationId,
    pathParams: matched.params, query, ...(body === undefined ? {} : { body }), stream: options.stream === true } };
  const endpoint = '/system/native-workspace/' + (options.stream ? 'stream' : 'request');
  if (options.stream) {
    if (isCustomerHostGuestView()) return customerHostResponse('POST', endpoint, request, { signal: options.signal, stream: true });
    const { fetchNativeRuntimeStream } = await import('./runtime-api');
    return fetchNativeRuntimeStream({ routeKind: 'native_workspace', nativeRequest: request }, options.signal);
  }
  let envelope: unknown;
  if (isCustomerHostGuestView()) {
    const response = await customerHostResponse('POST', endpoint, request, { signal: options.signal });
    if (!response.ok) throw Object.assign(Error('Native peer unavailable'), { status: response.status });
    envelope = await response.json();
  } else {
    const bridge = (window as any).electronAPI?.terminalControls;
    if (!bridge?.request) throw Error('Authenticated native request bridge unavailable');
    const response = await bridge.request({ method: 'POST', path: endpoint, body: request });
    if (response?.status !== 200) throw Object.assign(Error('Native peer unavailable'), { status: response?.status });
    envelope = response.data;
  }
  options.signal?.throwIfAborted();
  const value = envelope as { status?: number; headers?: Record<string, string>; bodyBase64?: string };
  if (!value || Object.keys(value).sort().join(',') !== 'bodyBase64,headers,status' || !Number.isInteger(value.status) ||
      value.status! < 200 || value.status! > 599 || typeof value.bodyBase64 !== 'string' || value.bodyBase64.length > 12 * 1024 * 1024 ||
      !value.headers || Object.entries(value.headers).some(([key, entry]) => !['content-type', 'cache-control'].includes(key) || typeof entry !== 'string' || /[\r\n]/.test(entry)))
    throw Error('Invalid native peer response');
  const bytes = Uint8Array.from(atob(value.bodyBase64), char => char.charCodeAt(0));
  return new Response([204, 205, 304].includes(value.status!) ? null : bytes, { status: value.status, headers: value.headers });
}
