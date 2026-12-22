/** The v2 request proof binds authorization, route and encrypted bytes together. */
export const REMOTE_REQUEST_PROOF_VERSION = '2';
export const REMOTE_REQUEST_MAX_AGE_MS = 5 * 60 * 1000;
export const REMOTE_REQUEST_FUTURE_SKEW_MS = 30_000;
/**
 * A request nonce with this prefix says that the page which signed it can open a sealed
 * reply. The nonce is signed, so a relay cannot add the prefix. Older computers ignore it.
 */
export const SEALED_REPLY_NONCE_PREFIX = 'sealed1_';
export type RemoteRequestProofContext = {
  version?: string;
  timestamp?: string;
  method: string;
  path: string;
  sessionToken: string;
};

export function canonicalRemoteRequestPath(path: string): string {
  const url = new URL(path, 'https://remote-request.invalid');
  let pathname = url.pathname.replace(/^\/remote-access\/api(?=\/|$)/, '') || '/';
  if (!pathname.startsWith('/')) pathname = '/' + pathname;
  // Signature fields are transport metadata, never authorization inputs.
  for (const key of ['_sig', '_nonce', '_ts', '_v']) url.searchParams.delete(key);
  // The React Native URLSearchParams polyfill does not reliably sort keys.
  // Sort entries by UTF-16 key order so every platform signs the same route.
  const entries = Array.from(url.searchParams.entries()).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0
  );
  const query = new URLSearchParams(entries).toString();
  return pathname + (query ? '?' + query : '');
}

export function requestProofExpiry(timestamp: string, now = Date.now()): number {
  if (!/^\d{13}$/.test(timestamp)) throw new Error('Invalid request timestamp');
  const issuedAt = Number(timestamp);
  if (
    issuedAt > now + REMOTE_REQUEST_FUTURE_SKEW_MS ||
    now - issuedAt > REMOTE_REQUEST_MAX_AGE_MS
  ) {
    throw new Error('Request signature expired');
  }
  return issuedAt + REMOTE_REQUEST_MAX_AGE_MS;
}

export function buildRemoteRequestProof(
  context: RemoteRequestProofContext,
  nonce: string,
  bodySha256: string,
  sessionSha256: string
): string {
  if (
    context.version !== REMOTE_REQUEST_PROOF_VERSION ||
    !context.timestamp ||
    !context.sessionToken ||
    !/^[A-Za-z0-9+/_=-]{16,128}$/.test(nonce) ||
    !/^[a-zA-Z]+$/.test(context.method) ||
    !/^[0-9a-f]{64}$/.test(bodySha256) ||
    !/^[0-9a-f]{64}$/.test(sessionSha256)
  )
    throw new Error('Invalid request proof context');
  return JSON.stringify([
    'aglit-remote-request-v2',
    context.method.toUpperCase(),
    canonicalRemoteRequestPath(context.path),
    sessionSha256,
    context.timestamp,
    nonce,
    bodySha256,
  ]);
}

/**
 * A large body travels as `content`, encrypted with a one-time key. That key is inside
 * the envelope, so the signature covers the envelope and AES-GCM covers the content.
 * Whoever verifies the signature must open `content` with that key or refuse the body.
 */
export function signedRemoteRequestBody(body: unknown): unknown {
  const envelope = body as { _aglitEncrypted?: unknown; content?: unknown } | null | undefined;
  if (envelope?._aglitEncrypted !== true || typeof envelope.content !== 'string') return body ?? {};
  const { content: _content, ...signed } = envelope;
  return signed;
}

export async function remoteRequestProofData(
  body: unknown,
  nonce: string,
  context: RemoteRequestProofContext
): Promise<string> {
  const digest = async (value: string) =>
    Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
      (byte) => byte.toString(16).padStart(2, '0')
    ).join('');
  return buildRemoteRequestProof(
    context,
    nonce,
    await digest(JSON.stringify(signedRemoteRequestBody(body))),
    await digest(context.sessionToken)
  );
}

export async function verifyRemoteRequestProof(options: {
  body: unknown;
  nonce: string;
  signature: string;
  context: RemoteRequestProofContext;
  verifySignature: (data: string, signature: string) => boolean | Promise<boolean>;
  claimNonce: (nonce: string, expiresAt: number) => Promise<boolean>;
  now?: number;
}): Promise<{
  valid: boolean;
  reason?: 'invalid_signature' | 'signature_expired' | 'nonce_reused';
}> {
  let expiresAt: number;
  try {
    expiresAt = requestProofExpiry(options.context.timestamp ?? '', options.now);
  } catch {
    return { valid: false, reason: 'signature_expired' };
  }
  try {
    const data = await remoteRequestProofData(options.body, options.nonce, options.context);
    if (!(await options.verifySignature(data, options.signature)))
      return { valid: false, reason: 'invalid_signature' };
    if (!(await options.claimNonce(options.nonce, expiresAt)))
      return { valid: false, reason: 'nonce_reused' };
    return { valid: true };
  } catch {
    return { valid: false, reason: 'invalid_signature' };
  }
}
