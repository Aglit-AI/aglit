import { verifyRemoteBootstrapIdentity } from './verified-device-identity';
import { buildRuntimeApiPath, RuntimeApiEndpoint, privateAssetRequest } from '@aglit-ai/types';
import { generateEncryptionKeyPair } from '@aglit-ai/crypto/browser-remote-session-encryption';
import { generateKeyPair, signRequestWithKey } from '@aglit-ai/crypto/request-signing';
import {
  decryptRemoteSessionPayload,
  encryptRemoteSessionPayload,
  isRemoteSessionEncryptedPayload,
  remoteSessionBase64ToBytes,
} from '@aglit-ai/crypto/remote-session-crypto';
import { buildRemoteSessionHeaders } from '@aglit-ai/crypto/remote-session';
import { getRemotePublicApiAuthHeaders, getRemoteUserEmail } from '../config/api-auth-storage';
import {
  connectionCacheId,
  deriveScopedConnectionAesKey,
  readScopedConnectionCache,
  persistScopedConnectionCache,
  deleteScopedConnectionCache,
  type ScopedConnection,
} from './scoped-remote-connection-cache';

import { remoteRequestPriority, scheduleRemoteAssetRead } from './remote-request-scheduling';
import { withRemoteReadBackoff } from './remote-read-backoff';

type Scope = { deviceId: string };
type Session = ScopedConnection;

// Explicit request scopes cannot borrow the selected page's mutable credentials.
// Keep handshakes per account/device/runtime chat; never commit them to page bootstrap state.
const sessions = new Map<string, Promise<Session>>();
let sessionAccount: string | null = null;

function publicHeaders(): Record<string, string> {
  const headers = { ...getRemotePublicApiAuthHeaders() };
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === 'x-aglit-remote-session') delete headers[key];
  }
  return headers;
}

async function responsePayload(response: Response, aesKey?: Uint8Array): Promise<any> {
  if (response.status === 204) return undefined;
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const failure =
      aesKey && isRemoteSessionEncryptedPayload(body)
        ? decryptRemoteSessionPayload(aesKey, body)
        : body;
    throw Object.assign(
      new Error(failure?.message || failure?.error || `Request failed (${response.status})`),
      {
        status: response.status,
        body: failure,
      }
    );
  }
  return body;
}

async function authenticate(scope: Scope, runtimeSessionId?: string): Promise<Session> {
  const [encryption, signing] = await Promise.all([generateEncryptionKeyPair(), generateKeyPair()]);
  const clientInstanceId = crypto.randomUUID();
  const url = new URL(
    buildRuntimeApiPath(RuntimeApiEndpoint.AUTHENTICATE, {}, 'remote'),
    window.location.origin
  );
  url.searchParams.set('deviceId', scope.deviceId);
  const response = await fetch(url, {
    method: 'POST',
    ...remoteRequestPriority(url.pathname),
    credentials: 'include',
    signal: AbortSignal.timeout(30_000),
    headers: {
      ...publicHeaders(),
      'Content-Type': 'application/json',
      'X-Aglit-Client-Instance': clientInstanceId,
      ...(runtimeSessionId ? { 'X-Aglit-Runtime-Session-Id': runtimeSessionId } : {}),
      'X-Aglit-Remote-Session': '',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: JSON.stringify({
      clientInstanceId,
      deviceId: scope.deviceId,
      signingPublicKey: signing.publicKeyBase64,
      signingKeyAlgorithm: signing.algorithm,
      encryptionPublicKey: encryption.publicKeyBase64,
      encryptionKeyAlgorithm: 'ECDH-P256',
    }),
  });
  const payload = await responsePayload(response);
  if (
    payload.authenticated !== true ||
    !payload.sessionToken ||
    !payload.serverEncryptionPublicKey
  ) {
    throw Object.assign(new Error(payload.message || 'Remote scope authentication required'), {
      status: 401,
    });
  }
  const identity = await verifyRemoteBootstrapIdentity(payload, {
    deviceId: scope.deviceId, sessionId: payload.remoteSessionId || payload.sessionId,
    sessionToken: payload.sessionToken, clientEncryptionPublicKey: encryption.publicKeyBase64,
    clientSigningPublicKey: signing.publicKeyBase64,
    serverEncryptionPublicKey: payload.serverEncryptionPublicKey,
  });
  const aesKey = await deriveScopedConnectionAesKey(
    encryption.privateKey,
    payload.serverEncryptionPublicKey
  );
  return {
    token: payload.sessionToken,
    deviceId: scope.deviceId,
    verifiedIdentityFingerprint: identity.verifiedIdentityFingerprint,
    clientInstanceId,
    signingKey: signing.privateKey,
    aesKey,
    cacheMaterial: {
      encryptionKey: encryption.privateKey,
      serverPublicKey: payload.serverEncryptionPublicKey,
    },
  };
}

async function waitForSession<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  if (signal.aborted) throw signal.reason ?? new DOMException('Request cancelled', 'AbortError');
  let abort!: () => void;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason ?? new DOMException('Request cancelled', 'AbortError'));
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function requestScopedRemote<T>(
  scope: Scope,
  path: string,
  method: string,
  body: unknown,
  options?: {
    signal?: AbortSignal;
    timeoutMs?: number;
    headers?: Record<string, string>;
    sessionId?: string;
    cache?: RequestCache;
    rawResponse?: boolean;
  },
  authRecoveryAttempted = false
): Promise<T> {
  // One budget includes cached credentials, shared handshake, GET and auth recovery.
  options = {
    ...options,
    signal:
      options?.signal ?? (options?.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined),
  };
  ({ method, path, body } = privateAssetRequest(method, path, body));
  const requestUrl = new URL(path, window.location.origin);
  requestUrl.searchParams.delete('workspaceId');
  path = /^https?:/i.test(path)
    ? requestUrl.toString()
    : requestUrl.pathname + requestUrl.search + requestUrl.hash;
  const account = getRemoteUserEmail();
  if (account !== sessionAccount) {
    sessions.clear();
    sessionAccount = account;
  }
  // The supervisor can keep a running chat on an older generation during a swap.
  // Authenticate on the same generation as its protected requests, including cold starts.
  const runtimeSessionId = options?.sessionId?.trim() || undefined;
  const key = JSON.stringify([scope.deviceId, runtimeSessionId ?? null]);
  const diskId = account ? connectionCacheId(account, scope.deviceId, runtimeSessionId) : null;
  let pending = sessions.get(key);
  if (!pending) {
    pending = (async () => {
      const cached =
        diskId && !authRecoveryAttempted ? await readScopedConnectionCache(diskId) : null;
      if (cached) return cached;
      // The handshake is shared by all readers in this scope. Each reader waits
      // within its own budget below; a short reader must not cancel the connection
      // that another reader or foreground retry is still waiting for.
      const session = await authenticate(scope, runtimeSessionId);
      if (diskId) void persistScopedConnectionCache(diskId, session);
      return session;
    })();
    sessions.set(key, pending);
    const ownPending = pending;
    void pending.catch(() => {
      if (sessions.get(key) === ownPending) sessions.delete(key);
    });
  }
  const session = await waitForSession(pending, options?.signal);
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const payload = hasBody
    ? encryptRemoteSessionPayload(body ?? {}, session.aesKey, length =>
        crypto.getRandomValues(new Uint8Array(length))
      )
    : undefined;
  const agentId =
    (body as { context?: { agentId?: string }; agentId?: string } | undefined)?.context?.agentId ||
    (body as { agentId?: string } | undefined)?.agentId;
  if (payload && agentId) Object.assign(payload, { agentId });
  const nonce = crypto.randomUUID();
  const timestamp = String(Date.now());
  const headers = buildRemoteSessionHeaders({
    headers: {
      ...publicHeaders(),
      ...options?.headers,
      'Content-Type': 'application/json',
      'X-Aglit-Client-Instance': session.clientInstanceId,
      ...(options?.sessionId ? { 'X-Aglit-Runtime-Session-Id': options.sessionId } : {}),
    },
    remoteSessionToken: session.token,
    signingHeaders: {
      'x-aglit-request-version': '2',
      'x-aglit-request-timestamp': timestamp,
      'x-aglit-request-nonce': nonce,
      'x-aglit-request-signature': await signRequestWithKey(
        session.signingKey,
        payload ?? {},
        nonce,
        { version: '2', timestamp, method, path, sessionToken: session.token }
      ),
    },
    payload,
  });
  const response = await fetch(path, {
    method,
    ...remoteRequestPriority(path),
    headers,
    credentials: 'include',
    signal: options?.signal,
    cache: options?.cache,
    ...(hasBody ? { body: JSON.stringify(payload) } : {}),
  });
  if (response.ok && response.status !== 204 && !response.headers.get('content-type')?.includes('json') && !response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new Error('Unencrypted remote response refused');
  }
  if (response.status === 401) {
    if (sessions.get(key) === pending) sessions.delete(key);
    if (diskId) void deleteScopedConnectionCache(diskId);
    if (!authRecoveryAttempted) {
      if (options?.signal?.aborted) {
        throw options.signal.reason ?? new DOMException('Request cancelled', 'AbortError');
      }
      await response.body?.cancel().catch(() => undefined);
      // A rejected credential means this request was not accepted. Repair it and retry
      // the same body once, preserving the caller's durable message/idempotency ID.
      return requestScopedRemote<T>(scope, path, method, body, options, true);
    }
  }
  if (response.status === 403 && diskId) {
    if (sessions.get(key) === pending) sessions.delete(key);
    void deleteScopedConnectionCache(diskId);
  }
  // SSE belongs to the same per-device encryption session as the request. Decode it
  // here so consumers never borrow the currently selected desktop's key.
  if (
    options?.rawResponse &&
    response.ok &&
    response.body &&
    response.headers.get('content-type')?.includes('text/event-stream')
  ) {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let pendingLine = '';
    const decodeLine = (line: string): string => {
      if (!line.startsWith('data:')) return line;
      let event: unknown;
      try {
        event = JSON.parse(line.slice(5).trim());
      } catch {
        throw new Error('Unencrypted remote event refused');
      }
      if (!isRemoteSessionEncryptedPayload(event)) throw new Error('Unencrypted remote event refused');
      return isRemoteSessionEncryptedPayload(event)
        ? 'data: ' + JSON.stringify(decryptRemoteSessionPayload(session.aesKey, event))
        : line;
    };
    const stream = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          pendingLine += decoder.decode(chunk, { stream: true });
          let end: number;
          while ((end = pendingLine.indexOf('\n')) >= 0) {
            controller.enqueue(encoder.encode(decodeLine(pendingLine.slice(0, end)) + '\n'));
            pendingLine = pendingLine.slice(end + 1);
          }
        },
        flush(controller) {
          pendingLine += decoder.decode();
          if (pendingLine) controller.enqueue(encoder.encode(decodeLine(pendingLine)));
        },
      })
    );
    const headers = new Headers(response.headers);
    headers.delete('x-aglit-encrypted');
    headers.delete('content-length');
    return new Response(stream, { status: response.status, headers }) as T;
  }

  if (
    options?.rawResponse &&
    (!response.ok ||
      response.status === 204 ||
      !response.headers.get('content-type')?.includes('json'))
  )
    return response as T;
  const result = await responsePayload(response, session.aesKey);
  if (response.ok && response.status !== 204 && !isRemoteSessionEncryptedPayload(result)) {
    throw new Error('Unencrypted remote response refused');
  }
  const decoded = isRemoteSessionEncryptedPayload(result)
    ? decryptRemoteSessionPayload(session.aesKey, result)
    : result;
  if (options?.rawResponse) {
    const binary = decoded?._binary && typeof decoded.data === 'string';
    const headers = new Headers();
    headers.set(
      'Content-Type',
      binary ? decoded.contentType || 'application/octet-stream' : 'application/json'
    );
    return new Response(
      binary
        ? Uint8Array.from(remoteSessionBase64ToBytes(decoded.data)).buffer
        : JSON.stringify(decoded),
      {
        status: response.status,
        headers,
      }
    ) as T;
  }
  return decoded as T;
}

type ScopedRequestOptions = NonNullable<Parameters<typeof requestScopedRemote>[4]>;
export const requestScopedRemoteJson = <T>(
  scope: Scope,
  path: string,
  method: string,
  body: unknown,
  options?: ScopedRequestOptions
): Promise<T> => {
  ({ method, path, body } = privateAssetRequest(method, path, body));
  const finiteRead = (!options?.rawResponse && (method === 'GET' || method === 'HEAD')) ||
    path.split('?')[0].endsWith('/assets/read');
  const timeoutMs = options?.timeoutMs ?? (finiteRead ? 12_000 : undefined);
  const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  const signal = options?.signal && timeout
    ? AbortSignal.any([options.signal, timeout])
    : options?.signal ?? timeout;
  const deviceKey = JSON.stringify([getRemoteUserEmail(), scope.deviceId]);
  const readKey = JSON.stringify([deviceKey, options?.sessionId ?? null]);
  const operation = () => requestScopedRemote<T>(scope, path, method, body, { ...options, signal });
  return waitForSession(scheduleRemoteAssetRead(
    path,
    () => finiteRead ? withRemoteReadBackoff(readKey, operation) : operation(),
    signal,
    deviceKey
  ), signal);
};

/** Authenticate and decrypt media with the target device's credentials, never the open page's. */
export const requestScopedRemoteRaw = (
  scope: Scope,
  path: string,
  options?: ScopedRequestOptions & { method?: string; body?: unknown }
): Promise<Response> => {
  const { method = 'GET', body, ...requestOptions } = options ?? {};
  return requestScopedRemoteJson<Response>(scope, path, method, body, {
    ...requestOptions,
    rawResponse: true,
  });
};
