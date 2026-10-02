import { buildRuntimeApiPath, RuntimeApiEndpoint } from '@aglit-ai/types';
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
import type { ChatHydrationDiagnostics } from './chatHydrationDiagnostics';

type Scope = { deviceId: string };
type Session = {
  token: string;
  clientInstanceId: string;
  signingKey: CryptoKey;
  aesKey: Uint8Array;
};

// Explicit request scopes cannot borrow the selected page's mutable credentials.
// Keep one handshake per account/device; never commit it to page bootstrap state.
const sessions = new Map<string, Promise<Session>>();
let sessionAccount: string | null = null;

function publicHeaders(): Record<string, string> {
  const headers = { ...getRemotePublicApiAuthHeaders() };
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === 'x-aglit-remote-session') delete headers[key];
  }
  return headers;
}

async function responsePayload(
  response: Response,
  diagnostics?: ChatHydrationDiagnostics
): Promise<any> {
  if (response.status === 204) return undefined;
  diagnostics?.mark('body_read_started');
  // Keep the existing response.json behavior when diagnostic collection is disabled.
  const body = diagnostics
    ? await response
        .text()
        .then(text => {
          diagnostics.body(text);
          try {
            const parsed = JSON.parse(text);
            diagnostics.payload('json_parse_complete', parsed);
            return parsed;
          } catch {
            diagnostics.mark('error', { code: 'invalid_json' });
            return null;
          }
        })
        .catch(error => {
          diagnostics.mark('error', {
            code: error?.name === 'AbortError' ? 'aborted' : 'request_failed',
          });
          return null;
        })
    : await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(
      new Error(body?.message || body?.error || `Request failed (${response.status})`),
      {
        status: response.status,
        body,
      }
    );
  }
  return body;
}

async function authenticate(scope: Scope): Promise<Session> {
  const [encryption, signing] = await Promise.all([generateEncryptionKeyPair(), generateKeyPair()]);
  const clientInstanceId = crypto.randomUUID();
  const url = new URL(
    buildRuntimeApiPath(RuntimeApiEndpoint.AUTHENTICATE, {}, 'remote'),
    window.location.origin
  );
  url.searchParams.set('deviceId', scope.deviceId);
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    signal: AbortSignal.timeout(30_000),
    headers: {
      ...publicHeaders(),
      'Content-Type': 'application/json',
      'X-Aglit-Client-Instance': clientInstanceId,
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
  const publicKey = await crypto.subtle.importKey(
    'spki',
    Uint8Array.from(remoteSessionBase64ToBytes(payload.serverEncryptionPublicKey)).buffer,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedSecret = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: publicKey },
    encryption.privateKey,
    256
  );
  const aesKey = new Uint8Array(await crypto.subtle.digest('SHA-256', sharedSecret));
  return { token: payload.sessionToken, clientInstanceId, signingKey: signing.privateKey, aesKey };
}

async function requestScopedRemote<T>(
  scope: Scope,
  path: string,
  method: string,
  body: unknown,
  options?: {
    signal?: AbortSignal;
    headers?: Record<string, string>;
    sessionId?: string;
    cache?: RequestCache;
    rawResponse?: boolean;
    hydrationDiagnostics?: ChatHydrationDiagnostics;
  }
): Promise<T> {
  const account = getRemoteUserEmail();
  if (account !== sessionAccount) {
    sessions.clear();
    sessionAccount = account;
  }
  const key = scope.deviceId;
  let pending = sessions.get(key);
  if (!pending) {
    pending = authenticate(scope);
    sessions.set(key, pending);
    const ownPending = pending;
    void pending.catch(() => {
      if (sessions.get(key) === ownPending) sessions.delete(key);
    });
  }
  const session = await pending;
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
      'x-aglit-request-nonce': nonce,
      'x-aglit-request-signature': await signRequestWithKey(
        session.signingKey,
        payload ?? {},
        nonce
      ),
    },
    payload,
  });
  const response = await fetch(path, {
    method,
    headers,
    credentials: 'include',
    signal: options?.signal,
    cache: options?.cache,
    ...(hasBody ? { body: JSON.stringify(payload) } : {}),
  });
  options?.hydrationDiagnostics?.mark('headers', { httpStatus: response.status });
  if (response.status === 401 && sessions.get(key) === pending) sessions.delete(key);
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
        return line;
      }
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
  const diagnostics = options?.hydrationDiagnostics;
  const result = await responsePayload(response, diagnostics);
  let decoded = result;
  if (isRemoteSessionEncryptedPayload(result)) {
    diagnostics?.mark('decrypt_started');
    try {
      decoded = decryptRemoteSessionPayload(session.aesKey, result);
      diagnostics?.payload('decrypt_complete', decoded);
    } catch (error) {
      diagnostics?.mark('error', { code: 'decrypt_failed' });
      throw error;
    }
  }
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
): Promise<T> => requestScopedRemote<T>(scope, path, method, body, options);

/** Authenticate and decrypt media with the target device's credentials, never the open page's. */
export const requestScopedRemoteRaw = (
  scope: Scope,
  path: string,
  options?: ScopedRequestOptions & { method?: string; body?: unknown }
): Promise<Response> => {
  const { method = 'GET', body, ...requestOptions } = options ?? {};
  return requestScopedRemote<Response>(scope, path, method, body, {
    ...requestOptions,
    rawResponse: true,
  });
};
