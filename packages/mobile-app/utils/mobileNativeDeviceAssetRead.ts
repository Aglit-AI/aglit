import schema from '@aglit-ai/types/schema/mobile-native-device-asset-read.schema.json';
import recentSchema from '@aglit-ai/types/schema/mobile-native-device-recent-chats.schema.json';
import { privateAssetRequest, createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types';
import {
  generateNonce, prepareEncryptedRemoteSessionRequest, prepareSignedRemoteSessionRequest, signRaw,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import * as ExpoCrypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { mobileDeviceIdentityStorageKey } from './mobileDeviceIdentity';
import type { RemoteSessionRecord } from '../remote-access/deviceSessionSelection';

type Provider = Parameters<typeof prepareEncryptedRemoteSessionRequest>[1];
const denied = (message: string, status = 403) => Object.assign(new Error(message), { status });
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
  scopeId: string;
  accountId: string | null;
  deviceIds: readonly string[];
  sessions: Record<string, RemoteSessionRecord>;
  signing: Provider['signing'];
  encryption: Provider['encryption'];
  headers: Record<string, string>;
  runtimeBaseUrl: string;
  signal?: AbortSignal;
};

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
  const session = context.sessions[deviceId];
  const assertCurrent = () => {
    const current = getContext();
    if (context.signal?.aborted) throw denied('native_device_read_timed_out', 408);
    if (!context.accountId || current.accountId !== context.accountId ||
        current.scopeId !== context.scopeId || value.scopeId !== context.scopeId ||
        !current.deviceIds.includes(deviceId) || current.sessions[deviceId] !== session ||
        current.signing !== context.signing || current.encryption !== context.encryption) {
      throw denied('native_asset_scope_changed');
    }
  };
  assertCurrent();
  let request: { method: string; path: string; body?: unknown };
  if (isRecent) {
    const client = createRuntimeApiClient({ baseUrl: context.runtimeBaseUrl, context: 'remote' });
    request = { method: 'GET', path: client.url(RuntimeApiEndpoint.LIST_CHATS, {}, { query: {
      deviceId, limit: value.limit as number, offset: value.offset as number,
      ...(value.agentId ? { agentId: value.agentId as string } : {}),
      ...(value.includeHidden !== undefined ? { includeHidden: value.includeHidden as boolean } : {}),
      ...(value.remoteAuthUserEmail ? { remoteAuthUserEmail: value.remoteAuthUserEmail as string } : {}),
    } }) };
  } else {
    const path = value.path as string;
    const url = new URL(path, context.runtimeBaseUrl);
    const keys = [...url.searchParams.keys()];
    if (url.origin !== new URL(context.runtimeBaseUrl).origin || url.hash ||
        url.searchParams.get('deviceId') !== deviceId ||
        new Set(keys).size !== keys.length ||
        (url.searchParams.has('agentId') && url.searchParams.get('agentId') !== 'root-agent') ||
        keys.some(key =>
          !['deviceId', 'agentId', 'workspaceId', 'devicePreviewVersion', 't', 'captureMode'].includes(key)) ||
        (url.searchParams.has('captureMode') && url.searchParams.get('captureMode') !== 'cached')) throw denied('invalid_asset_request', 400);
    request = privateAssetRequest('GET', path);
    if (request.method !== 'POST' || !request.path.startsWith('/remote-access/api/assets/read?') ||
        !/\.(?:png|jpe?g|webp|gif)$/i.test(url.pathname)) throw denied('invalid_asset_request', 400);
  }
  if (!session?.sessionToken || !session.serverPublicKey) throw denied('verified_device_session_required', 401);
  if (session.verifiedAccountId !== context.accountId ||
      !/^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? '')) throw denied('verified_device_session_required');
  const pin = await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(context.accountId!, deviceId));
  assertCurrent();
  if (pin !== session.verifiedIdentityFingerprint) throw denied('verified_device_session_required');
  const transportUrl = new URL(request.path, context.runtimeBaseUrl).toString();
  const prepare = isRecent ? prepareSignedRemoteSessionRequest : prepareEncryptedRemoteSessionRequest;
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
  const controller = new AbortController();
  const abort = () => controller.abort();
  context.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    let response: Response;
    try {
      response = await fetch(transportUrl, {
        method: request.method, headers: { ...prepared.headers, 'Content-Type': 'application/json' },
        ...(request.method === 'POST' ? { body: JSON.stringify(prepared.jsonBody) } : {}), signal: controller.signal,
      });
    } catch (error) {
      throw denied('native_device_read_transport_failed',
        error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name) ? 408 :
        error instanceof TypeError ? 503 : 403);
    }
    assertCurrent();
    if (!response.ok) throw denied(`native_asset_read_failed_${response.status}`, response.status);
    if (!response.headers.get('content-type')?.includes('application/json')) throw denied('authenticated_asset_required');
    const encoded = await readBoundedResponse(response);
    assertCurrent();
    if (await SecureStore.getItemAsync(mobileDeviceIdentityStorageKey(context.accountId!, deviceId)) !== pin) throw denied('native_asset_scope_changed');
    assertCurrent();
    if (encoded.length > 8 * 1024 * 1024) throw new Error('asset_too_large');
    const payload = prepared.decryptResponse?.(JSON.parse(encoded), response.status) as Record<string, unknown>;
    assertCurrent();
    if (isRecent) return payload;
    if (!payload || payload._binary !== true || payload.encoding !== 'base64' ||
        typeof payload.data !== 'string' || payload.data.length > 5592408 ||
        payload.data.length === 0 || payload.data.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.data) ||
        !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(payload.contentType))) {
      throw denied('authenticated_image_required');
    }
    return { dataBase64: payload.data, contentType: payload.contentType as string };
  } finally { clearTimeout(timer); context.signal?.removeEventListener('abort', abort); }
}
