import { matchRoute, privateAssetRequest, RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types';
import type { PrivateNativeRuntimeBridge, PrivateNativeRuntimeRequest } from '../../../host-setup-shared/src/contracts/private-native-runtime';
import {
  customerHostBridge, customerHostConfiguredAgent,
  isCustomerHostGuestView, leaveCustomerHostGuestView, readCustomerHostConnectionState,
} from './customer-host-transport';

let selected: PrivateNativeRuntimeBridge | null = null;
let ready = false;
let voiceAvailable = false;
let deviceId: string | null = null;
let employeeId: string | null = null;
let generation = 0;
let unsubscribe: (() => void) | undefined;
const invalidations = new Set<() => void>();

function invalidate() {
  ready = false;
  voiceAvailable = false;
  deviceId = null; employeeId = null;
  generation++;
  for (const listener of invalidations) {
    try { listener(); } catch { /* One consumer cannot suppress native revocation. */ }
  }
}

export function mobileNativeRuntimeBridge(): PrivateNativeRuntimeBridge | null {
  const bridge = typeof window === 'undefined' ? null :
    (window as unknown as { aglitNativeRuntime?: PrivateNativeRuntimeBridge }).aglitNativeRuntime;
  return bridge?.version === 1 && bridge.kind === 'mobile' &&
    ['getConnectionState', 'request', 'openStream', 'onInvalidated'].every(key => typeof bridge[key as keyof PrivateNativeRuntimeBridge] === 'function') ? bridge : null;
}

/** Native owns signed-out state, including documents retained across Fast Refresh. */
export function mobileNativeAccountSignIn(): (() => Promise<void>) | undefined {
  const bridge = mobileNativeRuntimeBridge();
  if (!bridge) return undefined;
  const available = document.documentElement?.getAttribute('data-aglit-native-account-sign-in');
  if (available === 'false') return undefined;
  if (bridge.signIn) return bridge.signIn;
  // The old runtime object is frozen. Use its native-owned navigation handoff.
  if (available === 'true') return async () => {
    window.location.assign('aglit-mobile://close-chat?action=sign-in');
  };
  return undefined;
}

/** Presentation selection only. The native boundary authorizes every operation. */
export const isMobileNativeRuntimeView = () => ready && selected !== null && selected === mobileNativeRuntimeBridge();
export const mobileNativeRuntimeVoiceAvailable = () => isMobileNativeRuntimeView() ? voiceAvailable : undefined;
export const isPrivateNativeRuntimeView = () => isMobileNativeRuntimeView() || isCustomerHostGuestView();
export const mobileNativeRuntimeEmployeeId = () => isMobileNativeRuntimeView() ? employeeId : null;
export const mobileNativeRuntimeDeviceId = () => isMobileNativeRuntimeView() ? deviceId : null;
export const privateNativeRuntimeBridge = () => mobileNativeRuntimeBridge() ?? customerHostBridge();
export const subscribePrivateNativeRuntimeInvalidation = (listener: () => void) => {
  invalidations.add(listener);
  return () => { invalidations.delete(listener); };
};

export async function readPrivateNativeRuntimeState() {
  const bridge = mobileNativeRuntimeBridge();
  if (!bridge) {
    if (selected) { unsubscribe?.(); unsubscribe = undefined; selected = null; invalidate(); }
    return readCustomerHostConnectionState();
  }
  if (selected !== bridge) {
    unsubscribe?.(); invalidate(); selected = bridge;
    unsubscribe = bridge.onInvalidated(invalidate);
  }
  const epoch = generation;
  const state = await bridge.getConnectionState();
  if (selected !== bridge || epoch !== generation) throw Error('Native runtime changed');
  if (!state || Object.keys(state).some(key => !['state', 'version', 'deviceId', 'voiceAvailable'].includes(key)) || state.version !== 1 ||
    !['setup', 'ready', 'unavailable', 'disconnected'].includes(state.state) ||
    (state.voiceAvailable !== undefined && typeof state.voiceAvailable !== 'boolean') ||
    (state.deviceId !== undefined && (typeof state.deviceId !== 'string' || !state.deviceId || state.deviceId.length > 256)) ||
    (state.state === 'ready' && !state.deviceId)) {
    invalidate(); throw Error('Native runtime state unavailable');
  }
  if (ready && (state.state !== 'ready' || state.deviceId !== deviceId)) invalidate();
  ready = state.state === 'ready';
  voiceAvailable = ready && state.voiceAvailable === true;
  deviceId = ready ? state.deviceId! : null;
  if (ready && !employeeId) { const id = await privateNativeRuntimeConfiguredAgent(); if (epoch !== generation || selected !== bridge) throw Error("Native runtime changed"); employeeId = id; }
  return state.state;
}

export function leavePrivateNativeRuntimeView() {
  unsubscribe?.(); unsubscribe = undefined; selected = null; invalidate(); leaveCustomerHostGuestView();
}

function operation(method: string, path: string, body: unknown): PrivateNativeRuntimeRequest {
  ({ method, path, body } = privateAssetRequest(method.toUpperCase(), path, body));
  const target = new URL(path, 'https://native-runtime.invalid');
  if (!path.startsWith('/') || target.origin !== 'https://native-runtime.invalid' || target.hash || path.length > 32768) throw Error('Scoped native runtime operation required');
  const matched = matchRoute(method, target.pathname.replace(/^\/(?:remote-access\/)?api\//, '/'));
  // These Mini Computer operations exist only behind the installed phone
  // capability; they declare no HTTP authorization exception or desktop SDK access.
  const mobileComputerOperation = matched && ['getOnDeviceComputer', 'getOnDeviceComputerDesktop', 'executeOnDeviceComputerTool'].includes(matched.operationId);
  if (!matched || !(mobileComputerOperation || RUNTIME_API_ROUTE_DEFS[matched.operationId].localSdkAlternative || RUNTIME_API_ROUTE_DEFS[matched.operationId].security.includes('localSdk'))) throw Error('Native runtime operation unavailable');
  const query: Record<string, string | string[]> = {};
  for (const key of new Set(target.searchParams.keys())) {
    const values = target.searchParams.getAll(key);
    query[key] = values.length === 1 ? values[0] : values;
  }
  return { version: 1, operationId: matched.operationId, pathParams: matched.params, query, ...(body === undefined ? {} : { body }) };
}

function headers(value: Record<string, string>): Headers {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.entries(value).some(([key, item]) =>
    !['content-type', 'cache-control'].includes(key.toLowerCase()) || typeof item !== 'string' || item.length > 1024 || /[\r\n]/.test(item))) throw Error('Closed native response headers required');
  return new Headers(value);
}

function bytes(value: string, maximum: number): Uint8Array {
  if (typeof value !== 'string' || value.length > Math.ceil(maximum / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw Error('Bounded native response required');
  const raw = atob(value);
  if (raw.length > maximum) throw Error('Native response budget exceeded');
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

export async function privateNativeRuntimeResponse(method: string, path: string, body: unknown, options: { signal?: AbortSignal; stream?: boolean } = {}): Promise<Response> {
  if (!isMobileNativeRuntimeView()) throw Error('Private mobile runtime unavailable');
  const bridge = selected!;
  const epoch = generation;
  return nativeBridgeResponse(bridge, () => {
    if (!isMobileNativeRuntimeView() || selected !== bridge || epoch !== generation) throw Error('Private native runtime changed');
  }, subscribePrivateNativeRuntimeInvalidation, method, path, body, options);
}

/** One response adapter for every native runtime bridge. `live` throws once the
 * caller's bridge is no longer the admitted one; the bridge still authorizes each operation. */
export async function nativeBridgeResponse(bridge: Pick<PrivateNativeRuntimeBridge, 'request' | 'openStream'>, live: () => void,
  onInvalidated: (listener: () => void) => () => void, method: string, path: string, body: unknown,
  options: { signal?: AbortSignal; stream?: boolean } = {}): Promise<Response> {
  const current = () => {
    if (options.signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    live();
  };
  current();
  const request = operation(method, path, body);
  if (!options.stream) {
    const result = await bridge.request(request); current();
    if (!result || Object.keys(result).sort().join(',') !== 'bodyBase64,headers,status' || !Number.isInteger(result.status) || result.status < 200 || result.status > 599) throw Error('Closed native response required');
    return new Response([204, 205, 304].includes(result.status) ? null : bytes(result.bodyBase64, 8 * 1024 * 1024).buffer as ArrayBuffer, { status: result.status, headers: headers(result.headers) });
  }
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let close: (() => void) | undefined;
  let ended = false, opened = false;
  let resolve!: (response: Response) => void, reject!: (error: Error) => void;
  const response = new Promise<Response>((ok, fail) => { resolve = ok; reject = fail; });
  let releaseInvalidation = () => {};
  const stop = (error?: Error) => {
    if (ended) return;
    ended = true; clearTimeout(timer); options.signal?.removeEventListener('abort', abort); releaseInvalidation(); close?.();
    try { if (error) controller.error(error); else controller.close(); } catch { /* The consumer may already have cancelled. */ }
    if (!opened) reject(error ?? Error('Native stream ended before opening'));
  };
  const abort = () => stop(new DOMException('Cancelled', 'AbortError'));
  const invalidated = () => stop(Error('Private native runtime changed'));
  const stream = new ReadableStream<Uint8Array>({ start(value) { controller = value; }, cancel() { stop(new DOMException('Cancelled', 'AbortError')); } }, { highWaterMark: 256 * 1024, size: value => value.byteLength });
  const timer = setTimeout(() => stop(Error('Native stream unavailable')), 30000);
  options.signal?.addEventListener('abort', abort, { once: true }); releaseInvalidation = onInvalidated(invalidated);
  void bridge.openStream(request, event => {
    if (ended) return;
    try {
      current();
      if (event.type === 'open') {
        if (opened || !Number.isInteger(event.status) || event.status < 200 || event.status > 599) throw Error('Invalid stream opening');
        const responseHeaders = headers(event.headers);
        const contentType = responseHeaders.get('content-type');
        const rejectedJson = event.status >= 400 && contentType === 'application/json';
        if (!rejectedJson && !contentType?.startsWith('text/event-stream')) throw Error('Native event stream required');
        opened = true; clearTimeout(timer); resolve(new Response(stream, { status: event.status, headers: responseHeaders }));
      } else if (event.type === 'data') {
        if (!opened || (controller.desiredSize ?? 0) <= 0) throw Error('Native stream budget exceeded');
        controller.enqueue(bytes(event.bytesBase64, 65536));
      } else if (event.type === 'end') stop();
      else stop(Error('Native stream interrupted'));
    } catch (error) { stop(error as Error); }
  }).then(value => { close = value; if (ended) close(); }).catch(error => stop(error));
  return response;
}

export async function privateNativeRuntimeConfiguredAgent(): Promise<string> {
  if (!isMobileNativeRuntimeView()) return customerHostConfiguredAgent();
  if (employeeId) return employeeId;
  const response = await privateNativeRuntimeResponse('GET', '/agents', undefined);
  if (!response.ok) throw Error('Native agent unavailable');
  const data = await response.json() as { agents?: Array<{ id?: unknown }> };
  const id = data.agents?.[0]?.id;
  if (data.agents?.length !== 1 || typeof id !== 'string' || !id || id.length > 256) throw Error('One configured native agent required');
  return id;
}
