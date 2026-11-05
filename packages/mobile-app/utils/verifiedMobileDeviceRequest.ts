import {
  generateNonce, prepareEncryptedRemoteSessionRequest, prepareSignedRemoteSessionRequest, signRaw,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import * as ExpoCrypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { mobileDeviceIdentityStorageKey } from './mobileDeviceIdentity';
import type { RemoteSessionRecord } from '../remote-access/deviceSessionSelection';

type Provider = Parameters<typeof prepareEncryptedRemoteSessionRequest>[1];
const denied = (message: string, status = 403) => Object.assign(new Error(message), { status });
const plainRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
/** Only stable error identifiers cross the native tool boundary; never expose response bodies. */
function safeFailureDiagnostic(payload: unknown): string | null {
  const root = plainRecord(payload), failure = root.error;
  const pieces: string[] = [];
  if (typeof failure === 'string' && /^[a-z][a-z0-9_:-]{0,63}$/.test(failure)) pieces.push(`reason=${failure}`);
  const error = plainRecord(failure);
  if (typeof error.code === 'number' && Number.isSafeInteger(error.code)) pieces.push(`rpc=${error.code}`);
  const data = plainRecord(error.data);
  if (typeof data.requiredParameter === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(data.requiredParameter)) pieces.push('required=' + data.requiredParameter);
  if (Array.isArray(data.issues)) for (const entry of data.issues.slice(0, 3)) {
    const issue = plainRecord(entry);
    const path = issue.path, code = issue.code;
    if (typeof path === 'string' && /^[A-Za-z0-9_$.[\]-]{1,64}$/.test(path) &&
        typeof code === 'string' && /^[a-z_]{1,32}$/.test(code)) pieces.push(`issue=${path}:${code}`);
  }
  return pieces.length ? pieces.join(',') : null;
}
async function readBoundedResponse(response: Response): Promise<string> {
  const maximum = 8 * 1024 * 1024;
  const advertised = response.headers.get('content-length');
  if (advertised !== null && (!/^\d+$/.test(advertised) || Number(advertised) > maximum)) throw denied('device_read_too_large', 400);
  const reader = response.body?.getReader?.();
  if (!reader) {
    // React Native may expose no stream. This cap bounds the returned value, not fetch allocation.
    const text = await response.text();
    if (text.length > maximum) throw denied('device_read_too_large', 400);
    return text;
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) throw denied('device_read_too_large', 400);
      chunks.push(value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new Response(bytes).text();
}
export type NativeDeviceAssetContext = {
  /** Account lifetime, independent of the currently displayed remote document. */
  accountScopeId?: string;
  scopeId: string;
  accountId: string | null;
  deviceIds: readonly string[];
  sessions: Record<string, RemoteSessionRecord>;
  signing: Provider['signing'] & { publicKeyBase64?: string };
  encryption: Provider['encryption'] & { publicKeyBase64?: string };
  headers: Record<string, string>;
  runtimeBaseUrl: string;
  signal?: AbortSignal;
};

/** Native callers construct closed operation requests; never expose this as a WebView HTTP proxy. */
export async function performVerifiedMobileDeviceRequest(
  scopeId: string, deviceId: string, request: { method: 'GET' | 'POST'; path: string; body?: unknown; timeoutMs?: number },
  getContext: () => NativeDeviceAssetContext
): Promise<Record<string, unknown>> {
  const context = getContext();
  const session = context.sessions[deviceId];
  const assertCurrent = () => {
    const current = getContext();
    if (context.signal?.aborted) throw denied('native_device_read_timed_out', 408);
    if (!context.accountId || current.accountId !== context.accountId ||
        current.scopeId !== context.scopeId || scopeId !== context.scopeId ||
        !current.deviceIds.includes(deviceId) || current.sessions[deviceId] !== session ||
        current.signing !== context.signing || current.encryption !== context.encryption) {
      throw denied('native_asset_scope_changed');
    }
  };
  assertCurrent();
  const url = new URL(request.path, context.runtimeBaseUrl);
  if (url.origin !== new URL(context.runtimeBaseUrl).origin || url.hash || url.searchParams.get('deviceId') !== deviceId) throw denied('invalid_device_request', 400);
  if (!session?.sessionToken || !session.serverPublicKey) throw denied('verified_device_session_required', 401);
  if (session.verifiedAccountId !== context.accountId ||
      !/^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? '')) throw denied('verified_device_session_required');
  const pin = await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(context.accountId!, deviceId));
  assertCurrent();
  if (pin !== session.verifiedIdentityFingerprint) throw denied('verified_device_session_required');
  const transportUrl = new URL(request.path, context.runtimeBaseUrl).toString();
  const prepare = request.method === 'GET' ? prepareSignedRemoteSessionRequest : prepareEncryptedRemoteSessionRequest;
  const prepared = prepare(request.body ?? {}, {
    requestContext: { method: request.method, path: transportUrl },
    signing: context.signing,
    encryption: { ...context.encryption, serverPublicKeyBase64: session.serverPublicKey },
    remoteSessionToken: session.sessionToken,
    headers: context.headers,
    randomBytes: ExpoCrypto.getRandomBytes,
    generateNonce,
    signRequest: ({ privateKeyBase64, dataToSign, algorithm }) => signRaw(privateKeyBase64, dataToSign, algorithm),
    getCachedAesKey: () => null,
  });
  assertCurrent();
  const timeoutMs = request.timeoutMs ?? 15000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) throw denied('invalid_device_request_timeout', 400);
  const controller = new AbortController();
  const abort = () => controller.abort();
  context.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch(transportUrl, {
        method: request.method, headers: { ...prepared.headers, 'Content-Type': 'application/json', Accept: 'application/json' },
        ...(request.method === 'POST' ? { body: JSON.stringify(prepared.jsonBody) } : {}), signal: controller.signal,
      });
    } catch (error) {
      throw denied('native_device_read_transport_failed',
        error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name) ? 408 :
        error instanceof TypeError ? 503 : 403);
    }
    assertCurrent();
    if (!response.ok) {
      let diagnostic: string | null = null;
      try {
        const encodedError = await readBoundedResponse(response);
        if (encodedError.length <= 65536) {
          const parsed = JSON.parse(encodedError) as unknown;
          let decoded = parsed;
          try { decoded = prepared.decryptResponse?.(parsed, response.status) ?? parsed; } catch { /* Plain JSON errors have no device envelope. */ }
          diagnostic = safeFailureDiagnostic(decoded) ?? safeFailureDiagnostic(parsed);
        }
      } catch { /* Preserve the HTTP status when an error body is unavailable. */ }
      throw Object.assign(denied(`native_asset_read_failed_${response.status}`, response.status), { diagnostic });
    }
    if (!response.headers.get('content-type')?.includes('application/json')) throw denied('authenticated_asset_required');
    const encoded = await readBoundedResponse(response);
    assertCurrent();
    if (await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(context.accountId!, deviceId)) !== pin) throw denied('native_asset_scope_changed');
    assertCurrent();
    if (encoded.length > 8 * 1024 * 1024) throw new Error('asset_too_large');
    const payload = prepared.decryptResponse?.(JSON.parse(encoded), response.status) as Record<string, unknown>;
    assertCurrent();
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw denied('authenticated_device_response_required');
    return payload;
  } finally { clearTimeout(timer); context.signal?.removeEventListener('abort', abort); }
}
