import {
  createRemoteFrameDecoder, createRemoteSessionResponseDecoder, generateNonce, isEncryptedEnvelope,
  prepareEncryptedRemoteSessionRequest, prepareSignedRemoteSessionRequest,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { deriveAESKey, openSessionPayloadInTurns, signRaw } from './mobileSessionCrypto';
import { buildRuntimeApiPath, RuntimeApiEndpoint } from '@aglit-ai/types';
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
// Only classify a nonce/status-bound device response. Never forward provider text.
function modelLimitDiagnostic(payload: unknown): string | null {
  const error = plainRecord(plainRecord(payload).error);
  switch (error.code) {
    case 'team_quota_exhausted':
    case 'team_user_quota_exhausted':
    case 'team_pool_model_exhausted':
      return error.code;
  }
  if (error.type !== 'rate_limit_error' || typeof error.message !== 'string') return null;
  if (error.message.startsWith('Shared Claude account: ') && error.message.includes('already serving'))
    return 'claude_host_concurrency';
  return 'provider_rate_limit';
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
  /** The computer answered 401 to a request signed with this session. */
  onSessionRejected?(deviceId: string, session: RemoteSessionRecord, reason: string | null): void;
};

// Thumbnails and attention reads fan out on the React Native JS thread. Reuse
// only the ECDH result for the same pinned session, never a nonce or decoder.
const keyLifetimeMs = 30_000;
type SessionKey = {
  material: ReturnType<typeof expiringMaterial>;
  matches: (context: NativeDeviceAssetContext, deviceId: string, pin: string) => boolean;
};
const sessionKeys = new WeakMap<RemoteSessionRecord, SessionKey>();

// Timer captures only the derived bytes. A delayed timer after suspension
// cannot extend the deadline, and a clock change cannot revive erased bytes.
function expiringMaterial(key: Uint8Array) {
  let expires = Date.now() + keyLifetimeMs;
  const discard = () => {
    expires = 0;
    key.fill(0);
    clearTimeout(timer);
  };
  const timer = setTimeout(discard, keyLifetimeMs);
  return { key, discard, expired: () => Date.now() >= expires };
}

function requestKey(
  { accountId, accountScopeId, scopeId, encryption }: NativeDeviceAssetContext,
  deviceId: string, session: RemoteSessionRecord, pin: string
) {
  const { sessionId, sessionToken, serverPublicKey } = session;
  const privateKey = encryption.privateKeyBase64;
  if (!privateKey || !serverPublicKey) throw denied('verified_device_session_required');
  const key = deriveAESKey(privateKey, serverPublicKey);
  const entry: SessionKey = {
    material: expiringMaterial(key),
    matches: (next, id, fingerprint) => id === deviceId && fingerprint === pin &&
      next.accountId === accountId && next.accountScopeId === accountScopeId && next.scopeId === scopeId &&
      next.encryption === encryption && next.encryption.privateKeyBase64 === privateKey &&
      session.sessionId === sessionId && session.sessionToken === sessionToken && session.serverPublicKey === serverPublicKey,
  };
  sessionKeys.set(session, entry);
  return entry;
}

function copyVerifiedKey(context: NativeDeviceAssetContext, deviceId: string, session: RemoteSessionRecord, pin: string) {
  let cached = sessionKeys.get(session);
  if (cached && (cached.material.expired() || !cached.matches(context, deviceId, pin))) {
    cached.material.discard();
    sessionKeys.delete(session);
    cached = undefined;
  }
  // A stream may outlive the cache entry or a session switch.
  return new Uint8Array((cached ?? requestKey(context, deviceId, session, pin)).material.key);
}

export type NativeDeviceReadObservation={phase:'before-pin'|'prepare'|'network'|'after-pin';edge:'start'|'complete'|'failed';elapsedMs:number;
  failure:'none'|'owner'|'session'|'transport'|'http'|'authentication'|'invalid'|'aborted'|'deadline'|'other';httpStatus:number|null};
export type NativeDeviceReadObserver=(event:NativeDeviceReadObservation)=>void;
type VerifiedStreamConsumer = (payload: unknown) => void | Promise<void>;

async function consumeVerifiedDeviceStream(response: Response, nonce: string, key: Uint8Array,
  assertCurrent: () => void, receive: VerifiedStreamConsumer) {
  const reader = response.body?.getReader();
  if (!reader) throw denied('authenticated_device_stream_required');
  const frames = createRemoteFrameDecoder({ channel: 'http', direction: 'response', requestNonce: nonce, httpStatus: response.status });
  const decoder = new TextDecoder();
  let pending = '';
  const accept = async (line: string) => {
    if (!line.startsWith('data:')) return;
    assertCurrent();
    const envelope: unknown = JSON.parse(line.slice(5).trim());
    if (!isEncryptedEnvelope(envelope)) throw denied('authenticated_device_stream_required');
    const frame = frames.accept(await openSessionPayloadInTurns(key, envelope, assertCurrent));
    if (!frame.done) await receive(frame.payload);
  };
  try {
    for (;;) {
      const next = await reader.read();
      assertCurrent();
      if (next.done) break;
      pending += decoder.decode(next.value, { stream: true });
      if (pending.length > 16 * 1024 * 1024) throw denied('device_read_too_large', 400);
      let end: number;
      while ((end = pending.indexOf('\n')) >= 0) {
        await accept(pending.slice(0, end));
        pending = pending.slice(end + 1);
      }
    }
    pending += decoder.decode();
    if (pending) await accept(pending);
    frames.assertComplete();
    assertCurrent();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Native callers construct closed operation requests; never expose this as a WebView HTTP proxy. */
export async function performVerifiedMobileDeviceRequest(
  scopeId: string, deviceId: string, request: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; path: string; body?: unknown; timeoutMs?: number; sessionId?: string },
  getContext: () => NativeDeviceAssetContext, observe?: NativeDeviceReadObserver, receive?: VerifiedStreamConsumer
): Promise<Record<string, unknown>> {
  const measured=async<T,>(phase:NativeDeviceReadObservation['phase'],action:()=>Promise<T>):Promise<T>=>{
    if(!observe)return action();
    const started=Date.now();
    const notify=(edge:NativeDeviceReadObservation['edge'],error?:unknown)=>{
      const text=error instanceof Error?error.message:'',status=error&&typeof error==='object'&&'status'in error?error.status:null;
      const failure:NativeDeviceReadObservation['failure']=!error?'none':/scope_changed|account|owner/i.test(text)?'owner':
        /verified_device_session|required.*session|pairing/i.test(text)?'session':/native_asset_read_failed_[1-5][0-9]{2}$/.test(text)?'http':
        /transport|fetch/i.test(text)?'transport':/authenticated|signature/i.test(text)?'authentication':
        /timed_out|deadline/i.test(text)?'deadline':/abort|cancel/i.test(text)?'aborted':/invalid/i.test(text)?'invalid':'other';
      try{observe({phase,edge,elapsedMs:Date.now()-started,failure,httpStatus:typeof status==='number'&&status>=100&&status<=599?status:null});}catch{/* Observation cannot alter request authority or delivery. */}
    };
    notify('start');try{const value=await action();notify('complete');return value;}catch(error){notify('failed',error);throw error;}
  };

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
  const serverPublicKey = session?.serverPublicKey;
  if (!session?.sessionToken || !serverPublicKey) throw denied('verified_device_session_required', 401);
  if (session.verifiedAccountId !== context.accountId ||
      !/^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? '')) throw denied('verified_device_session_required');
  // Identity fingerprints are public, non-authenticated pins. Read physically through
  // Expo's existing sync API to avoid the shared serial AsyncFunction queue.
  const pin = await measured('before-pin',async()=>{
    const value=SecureStore.getItem(mobileDeviceIdentityStorageKey(context.accountId!, deviceId));
    assertCurrent();if(value!==session.verifiedIdentityFingerprint)throw denied('verified_device_session_required');return value;
  });
  const transportUrl = new URL(request.path, context.runtimeBaseUrl).toString();
  let queryCount = 0;
  url.searchParams.forEach(() => { queryCount++; });
  const notificationSnapshot = request.method === 'GET' &&
    url.pathname === buildRuntimeApiPath(RuntimeApiEndpoint.ACTIVE_CHATS_STREAM, {}, 'remote') &&
    queryCount === 2 && url.searchParams.get('todoAttention') === 'true';
  if (receive && !notificationSnapshot && (request.method !== 'POST' || !url.pathname.endsWith('/models/responses')))
    throw denied('invalid_device_stream_request', 400);
  const preparationStarted=Date.now();
  const reportPreparation=(edge:'start'|'complete'|'failed')=>{
    try{observe?.({phase:'prepare',edge,elapsedMs:Date.now()-preparationStarted,
      failure:edge==='failed'?'other':'none',httpStatus:null});}catch{/* Diagnostics cannot alter signing. */}
  };
  reportPreparation('start');
  const timeoutMs = request.timeoutMs ?? 15000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120000) throw denied('invalid_device_request_timeout', 400);
  const key = copyVerifiedKey(context, deviceId, session, pin);
  const provider: Provider = {
    requestContext: { method: request.method, path: transportUrl },
    signing: context.signing,
    remoteSessionToken: session.sessionToken,
    headers: request.sessionId
      ? { ...context.headers, 'x-aglit-runtime-session-id': request.sessionId }
      : context.headers,
    randomBytes: ExpoCrypto.getRandomBytes,
    generateNonce,
    signRequest: ({ privateKeyBase64, dataToSign, algorithm }) => signRaw(privateKeyBase64, dataToSign, algorithm),
    getCachedAesKey: () => key,
  };
  const openPayload: Parameters<typeof prepareEncryptedRemoteSessionRequest>[2] = (openKey, envelope) =>
    openSessionPayloadInTurns(openKey, envelope, assertCurrent);
  // A DELETE without a body stays bodiless, as in the browser transport.
  const hasBody = request.method !== 'GET' && !(request.method === 'DELETE' && request.body === undefined);
  let prepared: ReturnType<typeof prepareSignedRemoteSessionRequest>;
  try {
    if (!hasBody) {
      const signed = prepareSignedRemoteSessionRequest(request.body ?? {}, provider);
      prepared = { ...signed, decryptResponse: createRemoteSessionResponseDecoder(key, signed.headers['x-aglit-request-nonce'], openPayload) };
    } else {
      prepared = prepareEncryptedRemoteSessionRequest(request.body ?? {}, provider, openPayload);
    }
    reportPreparation('complete');
    assertCurrent();
  } catch (error) {
    key.fill(0);
    reportPreparation('failed');
    throw error;
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  context.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const {response,encoded}=await measured('network',async()=>{
    let response: Response;
    try {
      const send = receive ? (await import('expo/fetch')).fetch as unknown as typeof fetch : fetch;
      response = await send(transportUrl, {
        method: request.method, headers: { ...prepared.headers, 'Content-Type': 'application/json', Accept: receive ? 'text/event-stream' : 'application/json' },
        ...(hasBody ? { body: JSON.stringify(prepared.jsonBody) } : {}), signal: controller.signal,
        ...(receive ? { redirect: 'error' as const } : {}),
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
        assertCurrent();
        if (encodedError.length <= 65536) {
          const parsed = JSON.parse(encodedError) as unknown;
          diagnostic = safeFailureDiagnostic(parsed);
          if (prepared.decryptResponse && isEncryptedEnvelope(parsed)) {
            const decoded = prepared.decryptResponse(parsed, response.status);
            const modelLimit = response.status === 429 && request.method === 'POST' && url.pathname.endsWith('/models/responses');
            diagnostic = (modelLimit ? modelLimitDiagnostic(decoded) : null) ?? safeFailureDiagnostic(decoded);
          }
        }
      } catch { /* Preserve the HTTP status when an error body is unavailable. */ }
      if (response.status === 401) context.onSessionRejected?.(deviceId, session, diagnostic);
      throw Object.assign(denied(`native_asset_read_failed_${response.status}`, response.status), { diagnostic });
    }
    if (receive) {
      const nonce = prepared.headers['x-aglit-request-nonce'];
      if (!nonce || !response.headers.get('content-type')?.includes('text/event-stream'))
        throw denied('authenticated_device_stream_required');
      await consumeVerifiedDeviceStream(response, nonce, key, () => {
        assertCurrent();
        if (controller.signal.aborted || SecureStore.getItem(mobileDeviceIdentityStorageKey(context.accountId!, deviceId)) !== pin)
          throw denied('native_asset_scope_changed');
      }, receive);
      return {response,encoded:null};
    }
    if (!response.headers.get('content-type')?.includes('application/json')) throw denied('authenticated_asset_required');
    return {response,encoded:await readBoundedResponse(response)};
    });
    assertCurrent();
    await measured('after-pin',async()=>{
      if(SecureStore.getItem(mobileDeviceIdentityStorageKey(context.accountId!, deviceId))!==pin)throw denied('native_asset_scope_changed');
      assertCurrent();
    });
    assertCurrent();
    if (encoded === null) return {};
    if (controller.signal.aborted) throw denied('native_device_read_timed_out', 408);
    if (encoded.length > 8 * 1024 * 1024) throw new Error('asset_too_large');
    const payload = await prepared.decryptResponse?.(JSON.parse(encoded), response.status) as Record<string, unknown>;
    assertCurrent();
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw denied('authenticated_device_response_required');
    return payload;
  } finally { key.fill(0); clearTimeout(timer); context.signal?.removeEventListener('abort', abort); }
}
