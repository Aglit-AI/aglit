import {readAccountServerSelection} from '../services/user/account-server-state';
import type { Request } from 'express';
import { createHash, createPublicKey, verify } from 'crypto';
import { isRestrictedTeamRole, type RestrictedTeamRole } from '@aglit-ai/types';
import { PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER } from './remote-auth-headers';

const WORKER_IDENTITY_PUBLIC_KEY_ENV = 'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY';
// SPKI of the public API worker signer. Verification always trusts this key.
// A machine env file may add another key for tests, but it must not replace this one.
export const REMOTE_WORKER_IDENTITY_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAoeWRN/V9J6sBqpQY2taCQ1kVfr1+bSYy16tApg04EPTzmjMXYHbsbjFj4/yIsE40CxN+ZmbpaPESkTOXz+Q72acmJ8pO6VJMr2kzIumzjuyn+vb3GsLbCdgnFyWg9Wfnqjs0KLc43nGfem/h9M0HfWDRqL1F/QswCdfFq5POKOzagTR9BdFH1DmlFLbzF5elbhtPmKwz9yWJRMUKFO7LCY/5PRVHpburW/wLE/rqhFsLT/6BX1CWApGCOOcH/fHD2TTrdkkK7Hdfrh2cd7w57vHPA4UD4KD80k+YWbMVUsSPwXfYk2SYL3Kddd6FfxCx04TRZYfaTcKzkTUYDmgYJwIDAQAB';
const WORKER_IDENTITY_VERSION = 'v1';
const WORKER_IDENTITY_ALGORITHM = 'RSA-SHA256';
const WORKER_IDENTITY_MAX_AGE_MS = 5 * 60 * 1000;
const WORKER_IDENTITY_MAX_FUTURE_SKEW_MS = 2 * 60 * 1000;
const WORKER_IDENTITY_NONCE_TTL_MS =
  WORKER_IDENTITY_MAX_AGE_MS + WORKER_IDENTITY_MAX_FUTURE_SKEW_MS;

const HEADER_WORKER_IDENTITY_SIGNATURE = 'x-aglit-worker-identity-signature';
const HEADER_WORKER_IDENTITY_TIMESTAMP = 'x-aglit-worker-identity-timestamp';
const HEADER_WORKER_IDENTITY_NONCE = 'x-aglit-worker-identity-nonce';
const HEADER_WORKER_IDENTITY_ALGORITHM = 'x-aglit-worker-identity-algorithm';
const HEADER_WORKER_IDENTITY_VERSION = 'x-aglit-worker-identity-version';
const HEADER_WORKER_IDENTITY_PATH = 'x-aglit-worker-identity-path';
const HEADER_WORKER_TEAM_ROLE = 'x-aglit-worker-team-role';
const HEADER_WORKER_SQUAD_SCOPE = 'x-aglit-worker-squad-scope';
const HEADER_WORKER_EMAIL_IDENTITY_SIGNATURE = 'x-aglit-worker-email-signature';
const HEADER_WORKER_EMAIL_IDENTITY_TIMESTAMP = 'x-aglit-worker-email-timestamp';
const HEADER_WORKER_EMAIL_IDENTITY_NONCE = 'x-aglit-worker-email-nonce';
const HEADER_WORKER_EMAIL_IDENTITY_ALGORITHM = 'x-aglit-worker-email-algorithm';
const HEADER_WORKER_EMAIL_IDENTITY_VERSION = 'x-aglit-worker-email-version';
const VERIFIED_WORKER_IDENTITY_CACHE_KEY = Symbol.for('aglit.remoteWorkerIdentityVerification');
const VERIFIED_WORKER_EMAIL_IDENTITY_CACHE_KEY = Symbol.for(
  'aglit.remoteWorkerEmailIdentityVerification'
);

const seenNonces = new Map<string, number>();
const seenEmailNonces = new Map<string, number>();

type RequestWithRawBody = Request & {
  rawBody?: string | Buffer | Uint8Array;
};

export interface RemoteWorkerIdentityClaims {
  email: string;
  userId: string | null;
  authMode: string;
  squadScope?: string;
  restrictedTeamRole?: RestrictedTeamRole;
}

export type RemoteWorkerIdentityVerificationResult =
  | {
      ok: true;
      claims: RemoteWorkerIdentityClaims;
    }
  | {
      ok: false;
      code:
        | 'REMOTE_WORKER_IDENTITY_MISSING'
        | 'REMOTE_WORKER_IDENTITY_CONFIG_MISSING'
        | 'REMOTE_WORKER_IDENTITY_EXPIRED'
        | 'REMOTE_WORKER_IDENTITY_REPLAYED'
        | 'REMOTE_WORKER_IDENTITY_INVALID';
      message: string;
    };

function normalizeHeaderValue(value: string | string[] | undefined): string | null {
  if (!value) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.length > 0 ? normalizeHeaderValue(value[0]) : null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function serializeRequestBody(body: unknown): string {
  if (body == null) {
    return '';
  }
  const canonicalizeJsonText = (value: string): string => {
    try {
      return JSON.stringify(JSON.parse(value));
    } catch {
      return value;
    }
  };
  if (typeof body === 'string') {
    return canonicalizeJsonText(body);
  }
  if (Buffer.isBuffer(body)) {
    return canonicalizeJsonText(body.toString('utf8'));
  }
  if (body instanceof Uint8Array) {
    return canonicalizeJsonText(Buffer.from(body).toString('utf8'));
  }
  return JSON.stringify(body);
}

function getRequestBodyForVerification(req: RequestWithRawBody): unknown {
  if (req.rawBody != null) {
    return req.rawBody;
  }
  return req.body;
}

function base64UrlEncode(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function sha256Base64Url(value: string): string {
  return base64UrlEncode(createHash('sha256').update(value, 'utf8').digest());
}


function isSignedPathAllowed(actualPath: string, signedPath: string | null): boolean {
  return !signedPath || signedPath === actualPath;
}

function normalizeBase64Der(keyMaterial: string): Buffer {
  const trimmed = keyMaterial.trim();
  if (trimmed.includes('BEGIN PUBLIC KEY')) {
    const pemContents = trimmed
      .replace(/-----BEGIN PUBLIC KEY-----/g, '')
      .replace(/-----END PUBLIC KEY-----/g, '')
      .replace(/\s/g, '');
    return Buffer.from(pemContents, 'base64');
  }
  return Buffer.from(trimmed, 'base64');
}

function buildWorkerIdentityPayload(input: {
  method: string;
  path: string;
  email: string;
  userId: string | null;
  authMode: string;
  timestamp: string;
  nonce: string;
  bodyHash: string;
  squadScope?: string;
  restrictedTeamRole?: RestrictedTeamRole;
}): string {
  return [
    `version=${WORKER_IDENTITY_VERSION}`,
    `method=${input.method.toUpperCase()}`,
    `path=${input.path}`,
    `email=${input.email}`,
    `userId=${input.userId ?? ''}`,
    `authMode=${input.authMode}`,
    `timestamp=${input.timestamp}`,
    `nonce=${input.nonce}`,
    `bodyHash=${input.bodyHash}`,
    ...(input.squadScope ? [`squadScope=${input.squadScope}`] : []),
    ...(input.restrictedTeamRole ? [`teamRole=${input.restrictedTeamRole}`] : []),
  ].join('\n');
}

function buildWorkerEmailIdentityPayload(input: {
  email: string;
  timestamp: string;
  nonce: string;
}): string {
  return [
    `version=${WORKER_IDENTITY_VERSION}`,
    `email=${input.email}`,
    `timestamp=${input.timestamp}`,
    `nonce=${input.nonce}`,
  ].join('\n');
}

function getWorkerIdentityTimeSkew(issuedAt: number, now = Date.now()) {
  return {
    now,
    issuedAt,
    ageMs: now - issuedAt,
    futureSkewMs: issuedAt - now,
    maxAgeMs: WORKER_IDENTITY_MAX_AGE_MS,
    maxFutureSkewMs: WORKER_IDENTITY_MAX_FUTURE_SKEW_MS,
  };
}

// Seen nonces live in memory, so a signature issued before this module loaded (a restart or
// HMR reload) could not be checked for replay. Refuse it as expired; only requests already in
// transit across a restart are affected, and a new request carries a new signature.
const NONCE_MEMORY_STARTED_AT = Date.now();

function isWorkerIdentityExpired(issuedAt: number, now = Date.now()): boolean {
  return (
    issuedAt < NONCE_MEMORY_STARTED_AT ||
    issuedAt < now - WORKER_IDENTITY_MAX_AGE_MS ||
    issuedAt > now + WORKER_IDENTITY_MAX_FUTURE_SKEW_MS
  );
}

function logWorkerIdentityExpired(input: {
  kind: 'request' | 'email';
  req: Request;
  issuedAt: number;
  now: number;
}): void {
  const path = input.req.originalUrl || input.req.url || input.req.path || '/';
  const skew = getWorkerIdentityTimeSkew(input.issuedAt, input.now);
  console.warn('[RemoteWorkerIdentity] Signature timestamp outside accepted window', {
    kind: input.kind,
    method: input.req.method?.toUpperCase?.() ?? input.req.method,
    path,
    issuedAt: new Date(input.issuedAt).toISOString(),
    now: new Date(input.now).toISOString(),
    ageMs: skew.ageMs,
    futureSkewMs: skew.futureSkewMs,
    maxAgeMs: skew.maxAgeMs,
    maxFutureSkewMs: skew.maxFutureSkewMs,
  });
}

function cleanupSeenNonces(now: number): void {
  for (const [nonce, expiresAt] of seenNonces.entries()) {
    if (expiresAt <= now) {
      seenNonces.delete(nonce);
    }
  }
}

type VerifiedWorkerIdentityCacheEntry = {
  signature: string;
  timestamp: string;
  nonce: string;
  claims: RemoteWorkerIdentityClaims;
};

type VerifiedWorkerEmailIdentityCacheEntry = {
  signature: string;
  timestamp: string;
  nonce: string;
  email: string;
};

function claimsEqual(left: RemoteWorkerIdentityClaims, right: RemoteWorkerIdentityClaims): boolean {
  return (
    left.email === right.email && left.userId === right.userId && left.authMode === right.authMode &&
    left.squadScope === right.squadScope && left.restrictedTeamRole === right.restrictedTeamRole
  );
}

let defaultPrivateWorkerIdentityPublicKey: string | undefined;

// The built-in private account server advertises its key over the same HTTPS
// discovery request used to configure its route. Explicit account selection wins.
export function setDefaultPrivateWorkerIdentityPublicKey(value: unknown): void {
  if (typeof value !== 'string' || value.length > 8192) throw Error('Private account server signing key unavailable');
  const key = createPublicKey({key: Buffer.from(value, 'base64'), format: 'der', type: 'spki'});
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
      key.export({type: 'spki', format: 'der'}).toString('base64') !== value)
    throw Error('Private account server signing key invalid');
  defaultPrivateWorkerIdentityPublicKey = value;
}

export function remoteWorkerIdentityPublicKeys(): string[] {
  const selected=readAccountServerSelection();
  if(selected.origin)return selected.workerIdentityPublicKey?[selected.workerIdentityPublicKey]:[];
  if (defaultPrivateWorkerIdentityPublicKey) return [defaultPrivateWorkerIdentityPublicKey];
  const keys = [REMOTE_WORKER_IDENTITY_PUBLIC_KEY];
  const configured = process.env[WORKER_IDENTITY_PUBLIC_KEY_ENV]?.trim();
  if (configured && configured !== REMOTE_WORKER_IDENTITY_PUBLIC_KEY) {
    keys.push(configured);
  }
  return keys;
}

function verifyPayloadWithWorkerKeys(
  payload: string,
  signature: string,
  failureMessage = 'Worker identity signature verification failed'
): { ok: true } | { ok: false; message: string } {
  const payloadBytes = Buffer.from(payload, 'utf8');
  const signatureBytes = Buffer.from(signature, 'base64');
  let lastError: string | null = null;
  let sawKey = false;
  for (const material of remoteWorkerIdentityPublicKeys()) {
    try {
      const publicKey = createPublicKey({
        key: normalizeBase64Der(material),
        format: 'der',
        type: 'spki',
      });
      sawKey = true;
      if (verify('sha256', payloadBytes, publicKey, signatureBytes)) {
        return { ok: true };
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'Worker identity verification failed';
    }
  }
  if (!sawKey) {
    return {
      ok: false,
      message: lastError ?? `${WORKER_IDENTITY_PUBLIC_KEY_ENV} is not configured`,
    };
  }
  return { ok: false, message: failureMessage };
}

/** Verifies an account-server (Worker) signature over a canonical payload with the trusted keys. */
export function verifyWorkerIdentitySignature(
  payload: string,
  signature: string
): { ok: true } | { ok: false; message: string } {
  return verifyPayloadWithWorkerKeys(payload, signature);
}

/**
 * Diagnostics for a failed signature: which single change to the verified fields
 * would have matched. Logs field shapes and lengths only, never header values that
 * carry proofs or the signature itself.
 */
function describeSignatureMismatch(input: {
  req: Request;
  path: string;
  signedPath: string | null;
  claims: RemoteWorkerIdentityClaims;
  timestamp: string;
  nonce: string;
  bodyHash: string;
  signature: string;
  issuedAt: number;
  now: number;
}): string {
  const { req, path, signedPath, claims, timestamp, nonce, bodyHash, signature } = input;
  const base = {
    method: req.method,
    path: signedPath ?? path,
    email: claims.email,
    userId: claims.userId,
    authMode: claims.authMode,
    timestamp,
    nonce,
    bodyHash,
    squadScope: claims.squadScope,
    restrictedTeamRole: claims.restrictedTeamRole,
  };
  const queryless = (value: string) => value.split('?')[0] ?? value;
  let decodedScope: string | undefined;
  try { decodedScope = claims.squadScope ? decodeURIComponent(claims.squadScope) : undefined; } catch { decodedScope = undefined; }
  const variants: Array<[string, typeof base]> = [
    ['no-squad-scope', { ...base, squadScope: undefined }],
    ['decoded-squad-scope', { ...base, squadScope: decodedScope }],
    ['no-team-role', { ...base, restrictedTeamRole: undefined }],
    ['no-scope-or-role', { ...base, squadScope: undefined, restrictedTeamRole: undefined }],
    ['actual-path', { ...base, path }],
    ['queryless-path', { ...base, path: queryless(signedPath ?? path) }],
    ['empty-body', { ...base, bodyHash: sha256Base64Url('') }],
    ['raw-email', { ...base, email: String(req.headers[PUBLIC_API_REMOTE_AUTH_USER_EMAIL_HEADER] ?? '').trim() }],
  ];
  const matched = variants
    .filter(([, variant]) => verifyPayloadWithWorkerKeys(buildWorkerIdentityPayload(variant), signature).ok)
    .map(([name]) => name);
  return [
    `matchedVariant=${matched.join(',') || 'none'}`,
    `signedPath=${signedPath == null ? 'absent' : signedPath === path ? 'same' : 'differs'}`,
    `squadScopeLength=${claims.squadScope?.length ?? 0}`,
    `teamRole=${claims.restrictedTeamRole ?? 'none'}`,
    `ageMs=${input.now - input.issuedAt}`,
  ].join(' ');
}

export function verifyRemoteWorkerIdentity(
  req: Request,
  identity: Omit<RemoteWorkerIdentityClaims, 'squadScope' | 'restrictedTeamRole'>
): RemoteWorkerIdentityVerificationResult {
  const squadScope = req.headers[HEADER_WORKER_SQUAD_SCOPE];
  if (squadScope !== undefined && (typeof squadScope !== 'string' || !squadScope || squadScope.length > 2048)) {
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Invalid signed squad scope header',
    };
  }
  const role = req.headers[HEADER_WORKER_TEAM_ROLE];
  if (role !== undefined && !isRestrictedTeamRole(role)) {
    return { ok: false, code: 'REMOTE_WORKER_IDENTITY_INVALID', message: 'Invalid signed team role' };
  }
  const claims: RemoteWorkerIdentityClaims = { ...identity, squadScope, restrictedTeamRole: role };
  const signature = normalizeHeaderValue(req.headers[HEADER_WORKER_IDENTITY_SIGNATURE]);
  const timestamp = normalizeHeaderValue(req.headers[HEADER_WORKER_IDENTITY_TIMESTAMP]);
  const nonce = normalizeHeaderValue(req.headers[HEADER_WORKER_IDENTITY_NONCE]);
  const algorithm = normalizeHeaderValue(req.headers[HEADER_WORKER_IDENTITY_ALGORITHM]);
  const version = normalizeHeaderValue(req.headers[HEADER_WORKER_IDENTITY_VERSION]);
  const signedPath = normalizeHeaderValue(req.headers[HEADER_WORKER_IDENTITY_PATH]);

  if (!signature || !timestamp || !nonce || !algorithm || !version) {
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_MISSING',
      message: 'Missing signed worker identity headers',
    };
  }

  if (algorithm !== WORKER_IDENTITY_ALGORITHM || version !== WORKER_IDENTITY_VERSION) {
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Unsupported worker identity signature metadata',
    };
  }

  const issuedAt = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(issuedAt)) {
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Worker identity timestamp is invalid',
    };
  }

  const now = Date.now();
  if (isWorkerIdentityExpired(issuedAt, now)) {
    logWorkerIdentityExpired({ kind: 'request', req, issuedAt, now });
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_EXPIRED',
      message: 'Worker identity signature expired',
    };
  }

  const cachedVerification = (
    req as Request & {
      [VERIFIED_WORKER_IDENTITY_CACHE_KEY]?: VerifiedWorkerIdentityCacheEntry;
    }
  )[VERIFIED_WORKER_IDENTITY_CACHE_KEY];
  if (
    cachedVerification &&
    cachedVerification.signature === signature &&
    cachedVerification.timestamp === timestamp &&
    cachedVerification.nonce === nonce &&
    claimsEqual(cachedVerification.claims, claims)
  ) {
    return {
      ok: true,
      claims,
    };
  }

  cleanupSeenNonces(now);
  if (seenNonces.has(nonce)) {
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_REPLAYED',
      message: 'Worker identity nonce was already used',
    };
  }

  const verificationBody = getRequestBodyForVerification(req as RequestWithRawBody);
  const bodyHash = sha256Base64Url(serializeRequestBody(verificationBody));
  const path = req.originalUrl || req.url || req.path || '/';
  if (!isSignedPathAllowed(path, signedPath)) {
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Worker identity signed path does not match request path',
    };
  }
  const payload = buildWorkerIdentityPayload({
    method: req.method,
    path: signedPath ?? path,
    email: claims.email,
    userId: claims.userId,
    authMode: claims.authMode,
    timestamp,
    nonce,
    bodyHash,
    squadScope: claims.squadScope,
    restrictedTeamRole: claims.restrictedTeamRole,
  });

  const verified = verifyPayloadWithWorkerKeys(payload, signature);
  if (!verified.ok) {
    const code =
      verified.message === `${WORKER_IDENTITY_PUBLIC_KEY_ENV} is not configured`
        ? 'REMOTE_WORKER_IDENTITY_CONFIG_MISSING'
        : 'REMOTE_WORKER_IDENTITY_INVALID';
    console.warn(
      `[RemoteWorkerIdentity] Verification failed: method=${req.method.toUpperCase()} path=${path} email=${claims.email} userId=${claims.userId ?? ''} authMode=${claims.authMode} bodyHash=${bodyHash} rawBody=${(req as RequestWithRawBody).rawBody != null} bodyType=${verificationBody == null ? 'null' : Buffer.isBuffer(verificationBody) ? 'buffer' : typeof verificationBody}`
      + ` ${describeSignatureMismatch({
        req, path, signedPath, claims, timestamp, nonce, bodyHash, signature, issuedAt, now,
      })}`
    );
    return {
      ok: false,
      code,
      message: verified.message,
    };
  }

  seenNonces.set(nonce, now + WORKER_IDENTITY_NONCE_TTL_MS);
  (
    req as Request & {
      [VERIFIED_WORKER_IDENTITY_CACHE_KEY]?: VerifiedWorkerIdentityCacheEntry;
    }
  )[VERIFIED_WORKER_IDENTITY_CACHE_KEY] = {
    signature,
    timestamp,
    nonce,
    claims: { ...claims },
  };
  return {
    ok: true,
    claims,
  };
}

export function verifyRemoteWorkerEmailIdentity(
  req: Request,
  email: string
): RemoteWorkerIdentityVerificationResult {
  const signature = normalizeHeaderValue(req.headers[HEADER_WORKER_EMAIL_IDENTITY_SIGNATURE]);
  const timestamp = normalizeHeaderValue(req.headers[HEADER_WORKER_EMAIL_IDENTITY_TIMESTAMP]);
  const nonce = normalizeHeaderValue(req.headers[HEADER_WORKER_EMAIL_IDENTITY_NONCE]);
  const algorithm = normalizeHeaderValue(req.headers[HEADER_WORKER_EMAIL_IDENTITY_ALGORITHM]);
  const version = normalizeHeaderValue(req.headers[HEADER_WORKER_EMAIL_IDENTITY_VERSION]);

  if (!signature || !timestamp || !nonce || !algorithm || !version) {
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_MISSING',
      message: 'Missing signed worker email identity headers',
    };
  }

  if (algorithm !== WORKER_IDENTITY_ALGORITHM || version !== WORKER_IDENTITY_VERSION) {
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Unsupported worker email identity signature metadata',
    };
  }

  const issuedAt = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(issuedAt)) {
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_INVALID',
      message: 'Worker email identity timestamp is invalid',
    };
  }

  const now = Date.now();
  if (isWorkerIdentityExpired(issuedAt, now)) {
    logWorkerIdentityExpired({ kind: 'email', req, issuedAt, now });
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_EXPIRED',
      message: 'Worker email identity signature expired',
    };
  }

  const cachedVerification = (
    req as Request & {
      [VERIFIED_WORKER_EMAIL_IDENTITY_CACHE_KEY]?: VerifiedWorkerEmailIdentityCacheEntry;
    }
  )[VERIFIED_WORKER_EMAIL_IDENTITY_CACHE_KEY];
  if (
    cachedVerification &&
    cachedVerification.signature === signature &&
    cachedVerification.timestamp === timestamp &&
    cachedVerification.nonce === nonce &&
    cachedVerification.email === email
  ) {
    return {
      ok: true,
      claims: { email, userId: null, authMode: 'email' },
    };
  }

  cleanupSeenNonces(now);
  for (const [seenNonce, expiresAt] of seenEmailNonces.entries()) {
    if (expiresAt <= now) {
      seenEmailNonces.delete(seenNonce);
    }
  }
  if (seenEmailNonces.has(nonce)) {
    return {
      ok: false,
      code: 'REMOTE_WORKER_IDENTITY_REPLAYED',
      message: 'Worker email identity nonce was already used',
    };
  }

  const payload = buildWorkerEmailIdentityPayload({
    email,
    timestamp,
    nonce,
  });

  const verified = verifyPayloadWithWorkerKeys(
    payload,
    signature,
    'Worker email identity signature verification failed'
  );
  if (!verified.ok) {
    return {
      ok: false,
      code:
        verified.message === `${WORKER_IDENTITY_PUBLIC_KEY_ENV} is not configured`
          ? 'REMOTE_WORKER_IDENTITY_CONFIG_MISSING'
          : 'REMOTE_WORKER_IDENTITY_INVALID',
      message: verified.message,
    };
  }

  seenEmailNonces.set(nonce, now + WORKER_IDENTITY_NONCE_TTL_MS);
  (
    req as Request & {
      [VERIFIED_WORKER_EMAIL_IDENTITY_CACHE_KEY]?: VerifiedWorkerEmailIdentityCacheEntry;
    }
  )[VERIFIED_WORKER_EMAIL_IDENTITY_CACHE_KEY] = {
    signature,
    timestamp,
    nonce,
    email,
  };
  return {
    ok: true,
    claims: { email, userId: null, authMode: 'email' },
  };
}
