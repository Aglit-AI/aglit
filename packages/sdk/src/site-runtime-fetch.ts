import { createPublicApiSecurityManager } from '@aglit-ai/public-api-client/browser-remote-session-manager';
import { authenticateRemoteDevicePairing, verifyRemoteBootstrapIdentity } from '@aglit-ai/public-api-client/browser-device-identity';
import type { DevicePairingRequest } from '@aglit-ai/crypto/remote-device-pairing';
import { decodeRemoteHttpResponse } from '@aglit-ai/crypto/remote-http-channel';
import { isRemoteBootstrapEnvelope } from '@aglit-ai/crypto/remote-bootstrap-envelope';
import { createRuntimeApiClient, RuntimeApiEndpoint } from '@aglit-ai/types/generated/runtime-api-types';
import type { FetchLike } from './http';

export type SiteRuntimeFetchOptions = {
  /** From the authenticated /_sites/context response, never URL claims. */
  deviceId: string;
  authenticatedEmail: string;
  baseUrl?: string;
  /** Optional original task/chat used to select its serving runtime generation. */
  runtimeSessionId?: string;
  signal?: AbortSignal;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

let siteRuntime: { key: string; pending: Promise<FetchLike> } | null = null;

const enterVerificationCode = (deviceId: string, signal?: AbortSignal): Promise<string> =>
  new Promise((resolve, reject) => {
    const dialog = document.createElement('dialog');
    const form = document.createElement('form');
    const label = document.createElement('label');
    label.textContent = `Enter the verification code for computer ${deviceId}`;
    const input = document.createElement('input');
    input.autocomplete = 'one-time-code';
    input.inputMode = 'numeric';
    input.pattern = '[0-9]{6}';
    input.maxLength = 6;
    input.required = true;
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = 'Verify';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    const finish = (code?: string) => {
      signal?.removeEventListener('abort', onAbort);
      dialog.close();
      dialog.remove();
      code ? resolve(code) : reject(new DOMException('Verification cancelled', 'AbortError'));
    };
    const onAbort = () => finish();
    form.onsubmit = event => { event.preventDefault(); if (input.value.trim()) finish(input.value.trim()); };
    cancel.onclick = () => finish();
    dialog.oncancel = event => { event.preventDefault(); finish(); };
    label.append(input);
    form.append(label, submit, cancel);
    dialog.append(form);
    document.body.append(dialog);
    if (signal?.aborted) { finish(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    dialog.showModal();
    input.focus();
  });

/**
 * Enroll this browser using the existing endpoint identity, key and 2FA policy,
 * then supply the standard signed/encrypted runtime fetch. The site login only
 * admits the request; the canonical runtime still decides key enrollment.
 */
export function createAuthenticatedSiteRuntimeFetch(options: SiteRuntimeFetchOptions): Promise<FetchLike> {
  if (typeof window === 'undefined' || !window.isSecureContext) throw new Error('A secure browser context is required');
  const origin = new URL(options.baseUrl ?? window.location.origin);
  if (origin.origin !== window.location.origin || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('The site runtime must use this exact origin');
  }
  const deviceId = options.deviceId?.trim();
  const email = options.authenticatedEmail?.trim().toLowerCase();
  if (!deviceId || !email || !email.includes('@')) throw new Error('Authenticated site account and device are required');
  const key = JSON.stringify([origin.origin, email, deviceId, options.runtimeSessionId ?? null]);
  // Canonical browser crypto is scoped once per page. A changed account/device
  // must reload rather than reuse keys configured for a previous principal.
  if (siteRuntime) {
    if (siteRuntime.key !== key) throw new Error('Site account or device changed; reload to connect');
    return siteRuntime.pending;
  }
  const pending = (async (): Promise<FetchLike> => {
    let sessionToken = '';
    let cryptoSessionId = '';
    const clientInstanceId = crypto.randomUUID();
    const security = createPublicApiSecurityManager({
        verifyDeviceIdentity: verifyRemoteBootstrapIdentity,
        setRemoteSessionToken: value => { sessionToken = value; },
        setRemoteSessionId: value => { cryptoSessionId = value; },
        setRemoteUserEmail: () => undefined,
        setPublicChatAuthSessionId: () => undefined,
        setPublicChatSessionOwnerToken: () => undefined,
        clearRemoteSessionToken: () => { sessionToken = ''; },
        clearRemoteSessionId: () => { cryptoSessionId = ''; },
        clearPublicChatAuthSessionId: () => undefined,
    });
    security.configureRuntimeSecurity({
      getEncryptionStorageKey: () => JSON.stringify([email, deviceId]),
      getAuthenticatedEmail: () => email,
      getAuthenticationScopeKey: () => key,
      getRemoteSessionClientId: () => clientInstanceId,
      getRemoteSessionToken: () => sessionToken,
      getDeviceId: () => deviceId,
      isRemoteUserChat: () => true,
    });
    const runtime = createRuntimeApiClient({ baseUrl: origin.origin, context: 'remote' });
    const result = await security.authenticateAndCommitBootstrap({
      clientInstanceId,
      authenticatedEmail: email,
      signingKeyExtractable: false,
      logPrefix: '[SiteRuntime]',
      request: async (body, { requestNonce }) => {
        const auth = async (verification?: { challengeId: string; pairing: DevicePairingRequest }) => {
          const prepared = runtime.prepare(RuntimeApiEndpoint.AUTHENTICATE, {
            ...body, deviceId,
            signingKeyAlgorithm: body.signingKeyAlgorithm === 'Ed25519' || body.signingKeyAlgorithm === 'RSA-SHA256'
              ? body.signingKeyAlgorithm : undefined,
            ...verification,
          });
          const response = await fetch(prepared.url, {
            method: prepared.method, credentials: 'same-origin', cache: 'no-store', signal: options.signal, redirect: 'error',
            headers: {
              'Content-Type': 'application/json',
              'X-Aglit-Client-Instance': clientInstanceId,
              'X-Requested-With': 'XMLHttpRequest',
              'X-Aglit-Bootstrap-Version': '2',
              'X-Aglit-Bootstrap-Nonce': requestNonce,
              ...(options.runtimeSessionId ? { 'X-Aglit-Runtime-Session-Id': options.runtimeSessionId } : {}),
            },
            body: JSON.stringify(prepared.body),
          });
          const payload = asRecord(await response.json());
          if (!response.ok && !payload.challenge) throw Object.assign(new Error('Computer access could not be authenticated'), { status: response.status });
          return payload;
        };
        let payload = await auth();
        if (!isRemoteBootstrapEnvelope(payload)) {
          if (payload.requiresApiKey === true) throw new Error('This computer requires its existing API-key setup before connecting');
          const challenge = asRecord(payload.challenge);
          const challengeId = typeof challenge.id === 'string' ? challenge.id
            : typeof challenge.challengeId === 'string' ? challenge.challengeId : null;
          if (!challengeId) throw new Error('Complete this computer’s existing access verification before connecting');
          const code = await enterVerificationCode(deviceId, options.signal);
          payload = await authenticateRemoteDevicePairing({
            code,
            binding: { deviceId, authenticatedEmail: email, challengeId, clientInstanceId,
              clientSigningPublicKey: body.signingPublicKey,
              clientEncryptionPublicKey: body.encryptionPublicKey },
            request: pairing => auth({ challengeId, pairing }),
          }) ?? {};
        }
        if (!isRemoteBootstrapEnvelope(payload)) throw new Error('Computer verification was not accepted');
        return payload;
      },
    });
    if (!result || !sessionToken || !cryptoSessionId) throw new Error('Verified computer session is unavailable');
    const scope = security.getAuthenticationScopeKey();
    const verifiedToken = sessionToken;
    const channelCrypto = await security.captureRemoteSessionCrypto();
    const assertCurrent = () => {
      if (security.getAuthenticationScopeKey() !== scope || sessionToken !== verifiedToken || !cryptoSessionId) throw new Error('Site runtime credentials changed; reload to connect');
    };
    return async (input, init) => {
      assertCurrent();
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin !== origin.origin || !url.pathname.startsWith('/remote-access/api/') || url.hash || url.pathname === '/remote-access/api/auth') {
        throw new Error('Only protected runtime requests on this site are allowed');
      }
      if (url.searchParams.has('deviceId') && url.searchParams.get('deviceId') !== deviceId) throw new Error('Remote device target changed');
      const headers = new Headers(request.headers);
      headers.forEach((_value, name) => {
        if (name.startsWith('x-aglit-') || name === 'authorization' || name === 'cookie') throw new Error('Caller-supplied runtime credentials are not allowed');
      });
      await security.waitForCredentialUpdate();
      assertCurrent();
      // Another same-origin frame can enroll its own endpoint session and update
      // stored server ECDH material. Keep this channel on its verified snapshot.
      const snapshot = channelCrypto;
      let payload: unknown = undefined;
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        const text = await request.text();
        let original: unknown = {};
        if (text) {
          if (!request.headers.get('content-type')?.includes('application/json')) throw new Error('Runtime body must use its JSON contract');
          original = JSON.parse(text);
        }
        const envelope = await snapshot.encrypt(original);
        const employeeId = asRecord(original).employeeId;
        payload = typeof employeeId === 'string' ? { ...envelope, employeeId } : envelope;
        headers.set('X-Aglit-Encrypted', '1');
      }
      const proof = await security.getSigningHeaders(payload ?? {}, {
        method: request.method, path: url.href, sessionToken,
      });
      assertCurrent();
      if (!proof) throw new Error('Verified runtime signing identity is unavailable');
      for (const [name, value] of Object.entries(proof)) headers.set(name, value);
      headers.set('X-Aglit-Remote-Session', sessionToken);
      headers.set('X-Aglit-Client-Instance', clientInstanceId);
      if (options.runtimeSessionId) headers.set('X-Aglit-Runtime-Session-Id', options.runtimeSessionId);
      if (payload !== undefined) headers.set('Content-Type', 'application/json');
      const response = await fetch(url.href, {
        method: request.method, headers, credentials: 'same-origin', cache: 'no-store',
        signal: request.signal, redirect: 'error',
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      assertCurrent();
      const decoded = await decodeRemoteHttpResponse(response, {
        requestNonce: headers.get('x-aglit-request-nonce') ?? '',
        isEnvelope: security.isEncryptedEnvelope,
        decrypt: snapshot.decrypt,
      });
      assertCurrent();
      return decoded;
    };
  })();
  siteRuntime = { key, pending };
  void pending.catch(() => {
    // A cancelled verification or transient bootstrap error may be retried by
    // this account without replacing an established channel or another attempt.
    if (siteRuntime?.pending === pending) siteRuntime = null;
  });
  return pending;
}
