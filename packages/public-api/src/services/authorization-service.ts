/**
 * Authorization Service - Session management and authentication
 * Handles Google and Apple OAuth verification, session creation, and cookie validation
 */

import type { NativeGoogleFailure } from '../auth/native-builtin-context';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';
import { accountPasskeyId, accountPasskeyPolicy, accountSessionCutoff, passkeyRequest, type AccountPasskeyPolicy, type PasskeyEnv, type SessionActivity } from './passkey-service';
import { readAccountSession, revokeAccountSession, type SessionAuthorityEnv } from './session-authority';
import { forgetChannelSessions, heldChannelSession, holdChannelSession } from '../worker/remote-access/channel-session-hold';
import type { User } from '@aglit-ai/types';
import type { KVNamespace } from '@cloudflare/workers-types';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

// One fixed official key set; no caller-selected issuer, discovery URL or trust key.
const googleNativeJwksUrl = 'https://www.googleapis.com/oauth2/v3/certs';
const googleNativeJwks = createRemoteJWKSet(new URL(googleNativeJwksUrl), {
  timeoutDuration: 5000,
  [customFetch]: async (url, init) => {
    if (new URL(url).href !== googleNativeJwksUrl) throw Error('invalid_google_jwks_endpoint');
    // Workerd rejects redirect:error. Manual mode never follows a redirect;
    // accepting only HTTP 200 preserves the fixed official signing-key origin.
    const response = await fetch(googleNativeJwksUrl, {...init, redirect: 'manual', signal: AbortSignal.timeout(5000)});
    if (response.status !== 200) { await response.body?.cancel(); throw Error('google_jwks_unavailable'); }
    return response;
  },
});

export type SessionPrincipal = 'human' | { computerId: string };

export function isComputerId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,127}$/.test(value);
}

function isComputerSessionPrincipal(value: unknown): value is { computerId: string } {
  return !!value && typeof value === 'object' && isComputerId((value as { computerId?: unknown }).computerId);
}

export interface AuthSession {
  sessionId: string;
  userId: string;
  email: string;
  createdAt: string;
  expiresAt: string;
  isValid: boolean;
  csrfToken: string;
  passkeyVersion?: string;
  passkeyVerifiedAt?: string;
  sessionGeneration?: string;
  principal?: SessionPrincipal;
  /** Set on a browser copy minted by session transfer; names the session it came from. */
  handoffFrom?: string;
}

/** Why a session stopped working. Stored in its revoke marker and returned on 401. */
export type SessionRevocationReason =
  | 'signed_out'
  | 'signed_out_from_another_session'
  | 'account_deleted'
  | 'unspecified';

const SESSION_REJECTION_MESSAGES: Record<string, string> = {
  signed_out: 'This sign-in was signed out with Sign out (on this device, or in a browser that was given this sign-in).',
  signed_out_from_another_session: 'This sign-in was signed out from another session\'s Sessions list.',
  account_deleted: 'The account was deleted.',
  unspecified: 'This sign-in was revoked.',
  session_signature_invalid: 'The account server no longer accepts this sign-in (its signing key changed).',
  session_not_registered: 'The account server no longer has this sign-in (its data was restored or reset).',
  session_policy_rejected: 'Your account signed out other sessions or requires verification again.',
  parent_signed_out: 'The app that opened this browser was signed out.',
};

export function describeSessionRejection(reason: string): string {
  return 'Signed out because: ' + (SESSION_REJECTION_MESSAGES[reason] ?? SESSION_REJECTION_MESSAGES.unspecified);
}

export interface SessionTokenRecord {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: string;
}

export interface SpoofTokenRecord {
  tokenId: string;
  actorUserId: string;
  actorEmail: string;
  actorSessionId?: string | null;
  subjectUserId: string;
  subjectEmail: string;
  subjectFirstName?: string;
  subjectLastName?: string;
  subjectPicture?: string;
  issuedAt: string;
  expiresAt: string;
}

export interface EmailSessionRefreshRecord {
  userId: string;
  email: string;
  expiresAt: string;
  sessionId?: string;
  sessionGeneration?: string;
  createdAt?: string;
  principal?: SessionPrincipal;
}

type SessionRenewal = Pick<AuthSession, 'userId' | 'email' | 'sessionId' | 'sessionGeneration'> &
  Partial<Pick<AuthSession, 'createdAt' | 'csrfToken' | 'passkeyVersion' | 'passkeyVerifiedAt' | 'principal'>>;

type SessionValidationCacheEntry = {
  session: AuthSession;
  cachedAt: number;
};

// Isolate + Cache API TTL for validated sessions. Logout evicts both layers.
// 1s was effectively a miss on every poll and drove origin KV reads.
const SESSION_VALIDATION_CACHE_TTL_MS = 30_000;
const SIGNED_SESSION_PREFIX = 's1.';
const SESSION_REVOKE_PREFIX = 'session-revoke:';
const NATIVE_SESSION_ID_PREFIX = 'native_';
export const PUBLIC_API_REMOTE_AUTH_SESSION_HEADER = 'x-aglit-public-chat-session';
const NATIVE_SESSION_REGISTRATION_PREFIX = 'native-session:';
// Older Desktop clients require an ISO expiry in their session envelope.
// Native session validity is governed by its server-side registration.
const NATIVE_SESSION_COMPATIBILITY_EXPIRY = '9999-12-31T23:59:59.999Z';
const SESSION_REVOKE_CACHE_TTL_SECONDS = 60;
// Sessions stay valid until explicit sign-out. Browsers cap cookie lifetime at
// 400 days, so session cookies use that ceiling instead of a session expiry.
const PERSISTENT_SESSION_COOKIE_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;
const SHARED_REVOKE_CACHE_TTL_SECONDS = Math.ceil(SESSION_VALIDATION_CACHE_TTL_MS / 1000);
const SESSION_VALIDATION_CACHE_MAX_ENTRIES = 256;
const AUTHORIZATION_KV_METRIC_SAMPLE_RATE = 0.01;
const GOOGLE_TOKEN_CACHE_TTL_MS = 5 * 60 * 1_000;
const GOOGLE_TOKEN_CACHE_MAX_ENTRIES = 256;
const sessionValidationCaches = new WeakMap<object, Map<string, SessionValidationCacheEntry>>();
const googleTokenCache = new Map<string, { userInfo: GoogleUserInfo; expiresAt: number }>();
const googleTokenVerifications = new Map<string, Promise<GoogleUserInfo | null>>();

const googleTokenCacheKey = (accessToken: string): string =>
  createHash('sha256').update(accessToken).digest('hex');

const cacheGoogleTokenVerification = (key: string, userInfo: GoogleUserInfo): void => {
  googleTokenCache.delete(key);
  googleTokenCache.set(key, { userInfo, expiresAt: Date.now() + GOOGLE_TOKEN_CACHE_TTL_MS });
  while (googleTokenCache.size > GOOGLE_TOKEN_CACHE_MAX_ENTRIES) {
    const oldestKey = googleTokenCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    googleTokenCache.delete(oldestKey);
  }
};

const isUsableSessionValidation = (session: AuthSession, now: number): boolean => {
  const recordExpiresAt = Date.parse(session.expiresAt);
  return session.isValid && Number.isFinite(recordExpiresAt) && recordExpiresAt > now;
};

type SharedRevokeCache = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete(request: Request): Promise<boolean>;
};

const getSharedRevokeCache = (): SharedRevokeCache | null => {
  const cacheStorage = (
    globalThis as typeof globalThis & {
      caches?: { default?: SharedRevokeCache };
    }
  ).caches;
  return cacheStorage?.default ?? null;
};

const isolateRevokeChecks = new Map<string, { revoked: boolean; originCheckedAt: number }>();
const ISOLATE_ORIGIN_REVOKE_RECHECK_MS = 60_000;
const ISOLATE_REVOKE_CHECKS_MAX_ENTRIES = 4096;

// One entry per canonical session id would otherwise grow for the isolate's lifetime.
const rememberIsolateRevokeCheck = (
  canonicalSessionId: string,
  state: { revoked: boolean; originCheckedAt: number }
): void => {
  isolateRevokeChecks.delete(canonicalSessionId);
  isolateRevokeChecks.set(canonicalSessionId, state);
  while (isolateRevokeChecks.size > ISOLATE_REVOKE_CHECKS_MAX_ENTRIES) {
    const oldest = isolateRevokeChecks.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    isolateRevokeChecks.delete(oldest);
  }
};

const sharedRevokeRequest = (canonicalSessionId: string): Request => {
  const digest = createHash('sha256').update(canonicalSessionId).digest('hex');
  // Cache API only stores URLs on this zone. A fake hostname never hits.
  return new Request(`https://console.aglit.ai/__aglit/session-revoke/${digest}`, {
    method: 'GET',
  });
};

const readSharedRevokeState = async (canonicalSessionId: string): Promise<boolean | null> => {
  const cache = getSharedRevokeCache();
  if (!cache) return null;
  try {
    const response = await cache.match(sharedRevokeRequest(canonicalSessionId));
    if (!response) return null;
    const value = (await response.clone().text()).trim();
    if (value === '1') return true;
    if (value === '0') return false;
    await cache.delete(sharedRevokeRequest(canonicalSessionId));
  } catch (error) {
    console.warn('[AuthService] Shared revoke cache read failed:', error);
  }
  return null;
};

const writeSharedRevokeState = async (
  canonicalSessionId: string,
  revoked: boolean
): Promise<void> => {
  const cache = getSharedRevokeCache();
  if (!cache) return;
  try {
    await cache.put(
      sharedRevokeRequest(canonicalSessionId),
      new Response(revoked ? '1' : '0', {
        headers: {
          'Cache-Control': `public, max-age=${SHARED_REVOKE_CACHE_TTL_SECONDS}`,
          'Content-Type': 'text/plain',
        },
      })
    );
  } catch (error) {
    console.warn('[AuthService] Shared revoke cache write failed:', error);
  }
};

const getSessionValidationCache = (
  sessions: KVNamespace
): Map<string, SessionValidationCacheEntry> => {
  const namespace = sessions as object;
  let cache = sessionValidationCaches.get(namespace);
  if (!cache) {
    cache = new Map();
    sessionValidationCaches.set(namespace, cache);
  }
  return cache;
};

const readCachedSessionValidation = (
  sessions: KVNamespace,
  sessionId: string,
  now: number
): AuthSession | null => {
  const cache = getSessionValidationCache(sessions);
  const entry = cache.get(sessionId);
  if (!entry) return null;
  const recordExpiresAt = Date.parse(entry.session.expiresAt);
  if (
    now - entry.cachedAt > SESSION_VALIDATION_CACHE_TTL_MS ||
    !entry.session.isValid ||
    !Number.isFinite(recordExpiresAt) ||
    recordExpiresAt <= now
  ) {
    cache.delete(sessionId);
    return null;
  }
  // Refresh insertion order so bounded eviction retains actively polled sessions.
  cache.delete(sessionId);
  cache.set(sessionId, entry);
  return entry.session;
};

const cacheSessionValidation = (sessions: KVNamespace, session: AuthSession): void => {
  const cache = getSessionValidationCache(sessions);
  cache.delete(session.sessionId);
  cache.set(session.sessionId, { session, cachedAt: Date.now() });
  while (cache.size > SESSION_VALIDATION_CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }
};

const evictSessionValidation = (sessions: KVNamespace, sessionId: string): void => {
  getSessionValidationCache(sessions).delete(sessionId);
};

const logAuthorizationKvMetric = (cache: 'isolate' | 'edge' | 'miss'): void => {
  if (Math.random() >= AUTHORIZATION_KV_METRIC_SAMPLE_RATE) return;
  console.info(
    '[CloudflareKVOperation]',
    JSON.stringify({
      namespace: 'USER_SESSIONS',
      sampleRate: AUTHORIZATION_KV_METRIC_SAMPLE_RATE,
      estimatedMultiplier: 1 / AUTHORIZATION_KV_METRIC_SAMPLE_RATE,
      caller: 'authorization-session-validate',
      flow: 'auth',
      keyPrefix: 'session:',
      reads: cache === 'miss' ? 1 : 0,
      cache,
    })
  );
};

interface GoogleUserInfo {
  id: string;
  email: string;
  verified_email: boolean;
  given_name: string;
  family_name: string;
  picture: string;
  loginAudience?: string;
  loginAuthorizedParty?: string;
}

interface GoogleOAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  id_token?: string;
  scope?: string;
}

interface GoogleIdTokenInfoResponse {
  aud?: string;
  azp?: string;
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  given_name?: string;
  family_name?: string;
  picture?: string;
  exp?: string | number;
}

interface MicrosoftOAuthTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

interface MicrosoftUserInfo {
  id?: string;
  mail?: string | null;
  userPrincipalName?: string;
  givenName?: string;
  surname?: string;
  displayName?: string;
}

// Apple Sign In types
interface AppleUserInfo {
  id: string; // Apple's unique user identifier (sub claim)
  email: string;
  emailVerified: boolean;
  firstName?: string;
  lastName?: string;
  matchedClientId?: string; // The audience from the identity token (Services ID or Bundle ID)
}

interface AppleTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
  refresh_token?: string;
  id_token: string;
}

interface AppleJWK {
  kty: string;
  kid: string;
  use: string;
  alg: string;
  n: string;
  e: string;
}

interface AppleJWKS {
  keys: AppleJWK[];
}

interface FacebookOAuthError {
  message?: string;
  type?: string;
  code?: number;
}

interface FacebookOAuthTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  error?: FacebookOAuthError;
}

interface FacebookPermissionEntry {
  permission?: string;
  status?: string;
}

interface FacebookPermissionsResponse {
  data?: FacebookPermissionEntry[];
  error?: FacebookOAuthError;
}

interface FacebookUserInfo {
  id: string;
  email?: string;
  name?: string;
  first_name?: string;
  last_name?: string;
  picture?: {
    data?: {
      url?: string;
    };
  };
}

interface FacebookProfileResponse extends FacebookUserInfo {
  error?: FacebookOAuthError;
}

interface XOAuthError {
  error?: string;
  error_description?: string;
}

interface XOAuthTokenResponse extends XOAuthError {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
}

interface XUserInfo {
  id: string;
  name?: string;
  username?: string;
  confirmed_email?: string;
  profile_image_url?: string;
}

interface XUserResponse {
  data?: XUserInfo;
  errors?: Array<{ detail?: string; title?: string }>;
}

interface XOAuth1VerifyCredentialsResponse {
  id_str?: string;
  name?: string;
  screen_name?: string;
  email?: string;
  profile_image_url_https?: string;
}

const X_USER_FIELDS_WITH_EMAIL = 'id,name,username,profile_image_url,confirmed_email';
const X_USER_FIELDS_FALLBACK = 'id,name,username,profile_image_url';

const oauth1PercentEncode = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );

const buildOAuth1SignatureBaseString = (
  method: string,
  url: string,
  params: Array<[string, string]>
): string => {
  const normalizedParams = params
    .map(([key, value]) => [oauth1PercentEncode(key), oauth1PercentEncode(value)] as const)
    .sort(([leftKey, leftValue], [rightKey, rightValue]) => {
      if (leftKey === rightKey) {
        return leftValue.localeCompare(rightValue);
      }
      return leftKey.localeCompare(rightKey);
    })
    .map(([key, value]) => `${key}=${value}`)
    .join('&');

  return [
    method.toUpperCase(),
    oauth1PercentEncode(url),
    oauth1PercentEncode(normalizedParams),
  ].join('&');
};

const buildOAuth1AuthorizationHeader = ({
  method,
  url,
  consumerKey,
  consumerSecret,
  token,
  tokenSecret,
  extraOauthParams = {},
  extraSignatureParams = {},
}: {
  method: string;
  url: string;
  consumerKey: string;
  consumerSecret: string;
  token?: string;
  tokenSecret?: string;
  extraOauthParams?: Record<string, string>;
  extraSignatureParams?: Record<string, string>;
}): string => {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: consumerKey,
    oauth_nonce: randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
    oauth_version: '1.0',
    ...extraOauthParams,
  };
  if (token) {
    oauthParams.oauth_token = token;
  }

  const signatureBaseString = buildOAuth1SignatureBaseString(method, url, [
    ...Object.entries(oauthParams),
    ...Object.entries(extraSignatureParams),
  ]);
  const signingKey = `${oauth1PercentEncode(consumerSecret)}&${oauth1PercentEncode(tokenSecret || '')}`;
  const oauthSignature = createHmac('sha1', signingKey)
    .update(signatureBaseString)
    .digest('base64');

  const headerParams = {
    ...oauthParams,
    oauth_signature: oauthSignature,
  };

  return `OAuth ${Object.entries(headerParams)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${oauth1PercentEncode(key)}=\"${oauth1PercentEncode(value)}\"`)
    .join(', ')}`;
};

// Observation is supplementary. Bound writes even when a signed-in client polls frequently.
const sessionActivityRecorded = new WeakMap<KVNamespace, Map<string, number>>();
const SESSION_ACTIVITY_INTERVAL_MS = 5 * 60_000;

/** Every Google OAuth client this deployment owns. An access token issued to any other app is not a login. */
type GoogleClientIdEnv = Partial<Record<
  'GOOGLE_LOGIN_CLIENT_ID' | 'GOOGLE_LOGIN_IOS_CLIENT_ID' | 'GOOGLE_LOGIN_ANDROID_CLIENT_ID' |
  'GOOGLE_CLIENT_ID' | 'GOOGLE_IOS_CLIENT_ID' | 'GOOGLE_ANDROID_CLIENT_ID' | 'GOOGLE_GMAIL_SEND_CLIENT_ID', string>>;
const googleAccessTokenAudiences = (env: GoogleClientIdEnv): string[] =>
  [env.GOOGLE_LOGIN_CLIENT_ID, env.GOOGLE_LOGIN_IOS_CLIENT_ID, env.GOOGLE_LOGIN_ANDROID_CLIENT_ID,
    env.GOOGLE_CLIENT_ID, env.GOOGLE_IOS_CLIENT_ID, env.GOOGLE_ANDROID_CLIENT_ID, env.GOOGLE_GMAIL_SEND_CLIENT_ID]
    .map(value => value?.trim()).filter((value): value is string => Boolean(value));

export type SessionValidationTiming = {
  /** 1 when a Staging/Dev channel socket's session hold answered the check. */
  held?: number;
  authority?: number;
  revocation?: number;
  passkeyPolicy?: number;
};

export const createAuthorizationService = (env: SessionAuthorityEnv & {
  USER_SESSIONS: KVNamespace;
  PASSKEY_STATE?: PasskeyEnv['PASSKEY_STATE'];
  ENVIRONMENT?: PasskeyEnv['ENVIRONMENT'];
  SESSION_HMAC_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
} & GoogleClientIdEnv, sessionActivity?: SessionActivity, sessionTiming?: SessionValidationTiming): AuthorizationService =>
  new AuthorizationService(env.USER_SESSIONS, {
    googleAccessTokenAudiences: googleAccessTokenAudiences(env),
    passkeyEnv: env,
    sessionActivity,
    sessionTiming,
    sessionSigningKey:
      env.SESSION_HMAC_SECRET?.trim() ||
      env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim() ||
      null,
  });

export class AuthorizationService {
  private sessions: KVNamespace;
  private readonly newSessionTokenRecords = new Set<string>();
  private readonly sessionSigningKey: string | null;
  private readonly SESSION_DURATION = 24 * 60 * 60 * 1000; // 24 hours
  private readonly SESSION_COOKIE_NAME = 'aglit_session_id';
  private readonly CSRF_COOKIE_NAME = 'aglit_csrf_token';
  private readonly SESSION_TOKEN_PREFIX = 'session-token:';
  private readonly EMAIL_SESSION_REFRESH_PREFIX = 'email-session-refresh:';
  private readonly EMAIL_SESSION_REFRESH_DURATION = 30 * 24 * 60 * 60 * 1000;
  private readonly SPOOF_TOKEN_PREFIX = 'spoof-token:';
  private readonly SPOOF_TOKEN_DURATION = 8 * 60 * 60 * 1000; // 8 hours

  private readonly passkeyEnv?: PasskeyEnv & SessionAuthorityEnv;
  private readonly sessionActivity?: SessionActivity;
  private readonly sessionTiming?: SessionValidationTiming;
  private readonly googleAccessTokenAudiences: ReadonlySet<string>;

  constructor(sessionsKV: KVNamespace, options: {
    sessionSigningKey?: string | null;
    googleAccessTokenAudiences?: readonly string[];
    passkeyEnv?: PasskeyEnv & SessionAuthorityEnv;
    sessionActivity?: SessionActivity;
    sessionTiming?: SessionValidationTiming;
  } = {}) {
    this.passkeyEnv = options.passkeyEnv;
    this.sessionActivity = options.sessionActivity;
    this.sessionTiming = options.sessionTiming;
    this.sessions = sessionsKV;
    this.sessionSigningKey = options.sessionSigningKey?.trim() || null;
    this.googleAccessTokenAudiences = new Set(options.googleAccessTokenAudiences ?? []);
  }

  /**
   * Exchange Google OAuth authorization code for access token and refresh token (server-side only)
   */
  async exchangeCodeForToken(
    authorizationCode: string,
    clientId: string,
    clientSecret: string,
    redirectUri?: string | null,
    codeVerifier?: string,
    expectedNonce?: string,
    reportFailure?: (failure: NativeGoogleFailure) => void
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    userInfo: GoogleUserInfo;
    expiresIn?: number;
    scopes?: string[];
  } | null> {
    try {
      console.log('🔍 [AuthService] Token exchange parameters:', {
        hasCode: !!authorizationCode,
        codeLength: authorizationCode?.length,
        clientIdLength: clientId?.length,
        hasClientSecret: !!clientSecret,
        redirectUri: redirectUri,
      });

      // Exchange authorization code for access token
      const tokenParams = new URLSearchParams({
        code: authorizationCode,
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
      });
      if (codeVerifier) {
        if (!/^[A-Za-z0-9_-]{43,128}$/.test(codeVerifier)) { reportFailure?.('google_exchange_input'); return null; }
        tokenParams.set('code_verifier', codeVerifier);
      }
      if (redirectUri && redirectUri.trim().length > 0) {
        tokenParams.set('redirect_uri', redirectUri);
      }

      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: tokenParams,
      });

      if (!tokenResponse.ok) {
        await tokenResponse.body?.cancel();
        reportFailure?.('google_token_endpoint');
        console.error('OAuth token exchange failed:', tokenResponse.status);
        return null;
      }

      const tokenData = (await tokenResponse.json()) as GoogleOAuthTokenResponse;
      const accessToken = tokenData.access_token as string;
      const refreshToken = tokenData.refresh_token as string | undefined; // Capture refresh token
      const expiresIn = tokenData.expires_in as number; // Capture token expiry (usually 3600 seconds)
      const idToken = tokenData.id_token as string | undefined;
      const scopes = String(tokenData.scope || '')
        .split(/\s+/)
        .map(scope => scope.trim())
        .filter(Boolean);

      if (!accessToken) {
        reportFailure?.('google_access_token_missing');
        console.error('No access token received from Google');
        return null;
      }

      let userInfo: GoogleUserInfo | null = null;
      if (expectedNonce !== undefined) {
        if (!idToken) { reportFailure?.('google_id_token_missing'); return null; }
        userInfo = await this.verifyGoogleLoginIdentityToken(idToken, [clientId], expectedNonce, reportFailure);
        if (!userInfo) return null;
      }
      if (!userInfo && idToken) {
        userInfo = this.parseGoogleIdToken(idToken, clientId);
      }

      if (!userInfo) {
        // Fallback: Get user info using the access token
        userInfo = await this.verifyGoogleApiAccessToken(accessToken);
        if (!userInfo) {
          userInfo = await this.verifyGoogleGmailAccessToken(accessToken);
        }
        if (!userInfo) {
          console.error('Failed to get user info with access token or ID token');
          return null;
        }
      }

      console.log('✅ [AuthService] Successfully exchanged code for tokens and user info', {
        hasAccessToken: !!accessToken,
        hasRefreshToken: !!refreshToken,
        expiresIn,
      });

      return { accessToken, refreshToken, expiresIn, userInfo, scopes };
    } catch (error) {
      reportFailure?.('google_exchange_runtime');
      if (expectedNonce === undefined) console.error('Error exchanging authorization code:', error);
      return null;
    }
  }

  /**
   * Refresh Google access token using refresh token
   */
  async refreshAccessToken(
    refreshToken: string,
    clientId: string,
    clientSecret: string
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    scopes?: string[];
    idToken?: string;
  } | null> {
    try {
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          refresh_token: refreshToken,
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'refresh_token',
        }),
      });

      if (!tokenResponse.ok) {
        const errorText = await tokenResponse.text();
        console.error('OAuth token refresh failed:', tokenResponse.status, errorText);
        return null;
      }

      const tokenData = (await tokenResponse.json()) as GoogleOAuthTokenResponse;
      const accessToken = tokenData.access_token as string;
      const newRefreshToken = tokenData.refresh_token as string | undefined; // Google may return new refresh token
      const expiresIn = tokenData.expires_in as number;
      const scopes = String(tokenData.scope || '')
        .split(/\s+/)
        .map(scope => scope.trim())
        .filter(Boolean);

      if (!accessToken) {
        console.error('No access token received from Google refresh');
        return null;
      }

      console.log('✅ [AuthService] Successfully refreshed access token', {
        hasAccessToken: !!accessToken,
        hasNewRefreshToken: !!newRefreshToken,
        expiresIn,
      });

      return {
        accessToken,
        refreshToken: newRefreshToken, // Use new refresh token if provided
        expiresIn,
        scopes,
        idToken: typeof tokenData.id_token === 'string' ? tokenData.id_token : undefined,
      };
    } catch (error) {
      console.error('Error refreshing access token:', error);
      return null;
    }
  }

  /**
   * Exchange Microsoft OAuth authorization code for access/refresh tokens and user profile.
   */
  async exchangeMicrosoftAuthorizationCode(
    authorizationCode: string,
    clientId: string,
    redirectUri: string,
    options?: {
      clientSecret?: string;
      codeVerifier?: string;
      tenantId?: string;
    }
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    scopes?: string[];
    userInfo?: {
      id: string;
      email: string;
      firstName?: string;
      lastName?: string;
      displayName?: string;
    };
  } | null> {
    try {
      const tenantId = options?.tenantId?.trim() || 'common';
      const tokenParams = new URLSearchParams({
        client_id: clientId,
        code: authorizationCode,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      });

      const clientSecret = options?.clientSecret?.trim();
      if (clientSecret) {
        tokenParams.set('client_secret', clientSecret);
      }

      const codeVerifier = options?.codeVerifier?.trim();
      if (codeVerifier) {
        tokenParams.set('code_verifier', codeVerifier);
      }

      const tokenResponse = await fetch(
        `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: tokenParams.toString(),
        }
      );
      const tokenPayload = (await tokenResponse.json()) as MicrosoftOAuthTokenResponse;
      const accessToken = tokenPayload.access_token?.trim();

      if (!tokenResponse.ok || !accessToken) {
        console.error(
          '❌ [AuthService] Microsoft token exchange failed:',
          tokenResponse.status,
          tokenPayload.error_description || tokenPayload.error || 'missing access_token'
        );
        return null;
      }

      const userResponse = await fetch(
        'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName,givenName,surname,displayName',
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        }
      );

      if (!userResponse.ok) {
        const errorText = await userResponse.text();
        console.error(
          '❌ [AuthService] Microsoft user profile lookup failed:',
          userResponse.status,
          errorText
        );
        return null;
      }

      const userPayload = (await userResponse.json()) as MicrosoftUserInfo;
      const microsoftId = userPayload.id?.trim();
      const microsoftEmail = (userPayload.mail || userPayload.userPrincipalName || '').trim();
      if (!microsoftId) {
        console.error('Microsoft user profile did not provide an account ID');
        return null;
      }

      const scopes = String(tokenPayload.scope || '')
        .split(/\s+/)
        .map(scope => scope.trim())
        .filter(Boolean);

      return {
        accessToken,
        refreshToken: tokenPayload.refresh_token?.trim() || undefined,
        expiresIn: tokenPayload.expires_in,
        scopes,
        userInfo: {
          id: microsoftId,
          email: microsoftEmail,
          firstName: userPayload.givenName?.trim() || undefined,
          lastName: userPayload.surname?.trim() || undefined,
          displayName: userPayload.displayName?.trim() || undefined,
        },
      };
    } catch (error) {
      console.error('❌ [AuthService] Error exchanging Microsoft authorization code:', error);
      return null;
    }
  }

  /**
   * Refresh Microsoft access token using refresh token.
   */
  async refreshMicrosoftToken(
    refreshToken: string,
    clientId: string,
    options?: {
      clientSecret?: string;
      tenantId?: string;
    }
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    scopes?: string[];
  } | null> {
    try {
      const tenantId = options?.tenantId?.trim() || 'common';
      const params = new URLSearchParams({
        client_id: clientId,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      });
      const clientSecret = options?.clientSecret?.trim();
      if (clientSecret) {
        params.set('client_secret', clientSecret);
      }

      const response = await fetch(
        `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: params.toString(),
        }
      );
      const payload = (await response.json()) as MicrosoftOAuthTokenResponse;
      const accessToken = payload.access_token?.trim();

      if (!response.ok || !accessToken) {
        console.error(
          '❌ [AuthService] Microsoft token refresh failed:',
          response.status,
          payload.error_description || payload.error || 'missing access_token'
        );
        return null;
      }

      const scopes = String(payload.scope || '')
        .split(/\s+/)
        .map(scope => scope.trim())
        .filter(Boolean);

      return {
        accessToken,
        refreshToken: payload.refresh_token?.trim() || undefined,
        expiresIn: payload.expires_in,
        scopes,
      };
    } catch (error) {
      console.error('❌ [AuthService] Error refreshing Microsoft access token:', error);
      return null;
    }
  }

  async getMicrosoftRefreshIdentity(accessToken: string): Promise<{ id: string; email?: string } | null> {
    const response = await fetch('https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return null;
    const profile = (await response.json()) as MicrosoftUserInfo;
    const id = typeof profile.id === 'string' ? profile.id.trim() : '';
    const email = [profile.mail, profile.userPrincipalName].find(value => typeof value === 'string' && value.trim()) ?? undefined;
    return id ? { id, email } : null;
  }

  /**
   * Exchange Facebook OAuth authorization code for a user access token.
   * Uses short-lived exchange first, then upgrades to long-lived token when available.
   */
  async exchangeFacebookAuthorizationCode(
    authorizationCode: string,
    appId: string,
    appSecret: string,
    redirectUri: string
  ): Promise<{
    accessToken: string;
    expiresIn?: number;
    scopes?: string[];
    userInfo?: FacebookUserInfo;
  } | null> {
    try {
      const tokenEndpoint = 'https://graph.facebook.com/v22.0/oauth/access_token';
      const shortLivedParams = new URLSearchParams({
        client_id: appId,
        client_secret: appSecret,
        redirect_uri: redirectUri,
        code: authorizationCode,
      });

      const shortLivedResponse = await fetch(`${tokenEndpoint}?${shortLivedParams.toString()}`, {
        method: 'GET',
      });
      const shortLivedPayload = (await shortLivedResponse.json()) as FacebookOAuthTokenResponse;

      const shortToken = shortLivedPayload.access_token?.trim();
      if (!shortLivedResponse.ok || !shortToken) {
        console.error(
          '❌ [AuthService] Facebook short-lived token exchange failed:',
          shortLivedResponse.status,
          shortLivedPayload.error?.message || 'missing access_token'
        );
        return null;
      }

      // Best-effort long-lived token exchange.
      const longLivedParams = new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: appId,
        client_secret: appSecret,
        fb_exchange_token: shortToken,
      });
      const longLivedResponse = await fetch(`${tokenEndpoint}?${longLivedParams.toString()}`, {
        method: 'GET',
      });
      let accessToken = shortToken;
      let expiresIn = shortLivedPayload.expires_in;
      if (longLivedResponse.ok) {
        const longLivedPayload = (await longLivedResponse.json()) as FacebookOAuthTokenResponse;
        if (longLivedPayload.access_token?.trim()) {
          accessToken = longLivedPayload.access_token.trim();
          expiresIn = longLivedPayload.expires_in;
        }
      }

      const encodedAccessToken = encodeURIComponent(accessToken);
      const [permissionsResponse, profileResponse] = await Promise.all([
        fetch(`https://graph.facebook.com/v22.0/me/permissions?access_token=${encodedAccessToken}`),
        fetch(
          `https://graph.facebook.com/v22.0/me?fields=id,name,email,first_name,last_name,picture&access_token=${encodedAccessToken}`
        ),
      ]);

      let scopes: string[] | undefined;
      if (permissionsResponse.ok) {
        const permissionsPayload =
          (await permissionsResponse.json()) as FacebookPermissionsResponse;
        scopes = (permissionsPayload.data || [])
          .filter(entry => entry.status === 'granted' && typeof entry.permission === 'string')
          .map(entry => String(entry.permission).trim())
          .filter(Boolean);
      }

      let userInfo: FacebookUserInfo | undefined;
      if (profileResponse.ok) {
        const profilePayload = (await profileResponse.json()) as FacebookProfileResponse;
        if (typeof profilePayload.id === 'string' && profilePayload.id.trim()) {
          userInfo = {
            id: profilePayload.id,
            email: profilePayload.email,
            name: profilePayload.name,
            first_name: profilePayload.first_name,
            last_name: profilePayload.last_name,
            picture: profilePayload.picture,
          };
        }
      }

      console.log('✅ [AuthService] Facebook code exchanged successfully', {
        hasAccessToken: !!accessToken,
        expiresIn,
        scopeCount: scopes?.length ?? 0,
        hasUserInfo: !!userInfo?.id,
      });

      return { accessToken, expiresIn, scopes, userInfo };
    } catch (error) {
      console.error('❌ [AuthService] Error exchanging Facebook authorization code:', error);
      return null;
    }
  }

  async exchangeXAuthorizationCode(
    authorizationCode: string,
    clientId: string,
    redirectUri: string,
    codeVerifier: string,
    clientSecret?: string
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    scopes?: string[];
    userInfo?: XUserInfo;
  } | null> {
    try {
      const normalizedClientSecret = clientSecret?.trim();
      const tokenParams = new URLSearchParams({
        grant_type: 'authorization_code',
        code: authorizationCode,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
      });
      if (!normalizedClientSecret) {
        tokenParams.set('client_id', clientId);
      }

      const tokenHeaders: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
      };
      if (normalizedClientSecret) {
        tokenHeaders.Authorization = `Basic ${btoa(`${clientId}:${normalizedClientSecret}`)}`;
      }

      const tokenResponse = await fetch('https://api.x.com/2/oauth2/token', {
        method: 'POST',
        headers: tokenHeaders,
        body: tokenParams.toString(),
      });
      const tokenPayload = (await tokenResponse.json()) as XOAuthTokenResponse;
      const accessToken = tokenPayload.access_token?.trim();

      if (!tokenResponse.ok || !accessToken) {
        console.error(
          '❌ [AuthService] X token exchange failed:',
          tokenResponse.status,
          tokenPayload.error_description || tokenPayload.error || 'missing access_token'
        );
        return null;
      }

      const scopes = String(tokenPayload.scope || '')
        .split(/\s+/)
        .map(scope => scope.trim())
        .filter(Boolean);

      const userInfo = await this.getXOAuthUser(accessToken);

      console.log('✅ [AuthService] X code exchanged successfully', {
        hasAccessToken: !!accessToken,
        hasRefreshToken: !!tokenPayload.refresh_token,
        expiresIn: tokenPayload.expires_in,
        scopeCount: scopes.length,
        hasUserInfo: !!userInfo?.id,
      });

      return {
        accessToken,
        refreshToken: tokenPayload.refresh_token?.trim() || undefined,
        expiresIn: tokenPayload.expires_in,
        scopes,
        userInfo,
      };
    } catch (error) {
      console.error('❌ [AuthService] Error exchanging X authorization code:', error);
      return null;
    }
  }

  private async getXOAuthUser(accessToken: string): Promise<XUserInfo | undefined> {
    for (const userFields of [X_USER_FIELDS_WITH_EMAIL, X_USER_FIELDS_FALLBACK]) {
      const response = await fetch(`https://api.x.com/2/users/me?user.fields=${userFields}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!response.ok) continue;
      const payload = (await response.json()) as XUserResponse;
      if (payload.data?.id?.trim()) return payload.data;
    }
    return undefined;
  }

  async refreshXToken(
    refreshToken: string,
    clientId: string,
    clientSecret?: string
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    scopes?: string[];
    userInfo?: XUserInfo;
  } | null> {
    try {
      const normalizedClientSecret = clientSecret?.trim();
      const params = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      if (!normalizedClientSecret) {
        params.set('client_id', clientId);
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
      };
      if (normalizedClientSecret) {
        headers.Authorization = `Basic ${btoa(`${clientId}:${normalizedClientSecret}`)}`;
      }

      const response = await fetch('https://api.x.com/2/oauth2/token', {
        method: 'POST',
        headers,
        body: params.toString(),
      });
      const payload = (await response.json()) as XOAuthTokenResponse;
      const accessToken = payload.access_token?.trim();

      if (!response.ok || !accessToken) {
        console.error(
          '❌ [AuthService] X token refresh failed:',
          response.status,
          payload.error_description || payload.error || 'missing access_token'
        );
        return null;
      }

      const scopes = String(payload.scope || '')
        .split(/\s+/)
        .map(scope => scope.trim())
        .filter(Boolean);

      return {
        accessToken,
        refreshToken: payload.refresh_token?.trim() || undefined,
        expiresIn: payload.expires_in,
        scopes,
        userInfo: await this.getXOAuthUser(accessToken).catch(() => undefined),
      };
    } catch (error) {
      console.error('❌ [AuthService] Error refreshing X access token:', error);
      return null;
    }
  }

  async createXRequestToken(
    callbackUrl: string,
    consumerKey: string,
    consumerSecret: string
  ): Promise<{
    oauthToken: string;
    oauthTokenSecret: string;
    authUrl: string;
  } | null> {
    try {
      const endpoint = 'https://api.x.com/oauth/request_token';
      const authorization = buildOAuth1AuthorizationHeader({
        method: 'POST',
        url: endpoint,
        consumerKey,
        consumerSecret,
        extraOauthParams: {
          oauth_callback: callbackUrl,
        },
      });

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: authorization,
        },
      });
      const responseText = await response.text();
      const payload = new URLSearchParams(responseText);
      const oauthToken = payload.get('oauth_token')?.trim();
      const oauthTokenSecret = payload.get('oauth_token_secret')?.trim();

      if (!response.ok || !oauthToken || !oauthTokenSecret) {
        console.error(
          '❌ [AuthService] X request token exchange failed:',
          response.status,
          responseText
        );
        return null;
      }

      return {
        oauthToken,
        oauthTokenSecret,
        authUrl: `https://api.x.com/oauth/authenticate?oauth_token=${encodeURIComponent(oauthToken)}`,
      };
    } catch (error) {
      console.error('❌ [AuthService] Error creating X request token:', error);
      return null;
    }
  }

  async exchangeXOAuth1RequestToken(
    oauthToken: string,
    oauthVerifier: string,
    oauthTokenSecret: string,
    consumerKey: string,
    consumerSecret: string
  ): Promise<{
    accessToken: string;
    accessTokenSecret: string;
    userInfo?: XUserInfo;
  } | null> {
    try {
      const accessTokenEndpoint = 'https://api.x.com/oauth/access_token';
      const accessTokenAuthorization = buildOAuth1AuthorizationHeader({
        method: 'POST',
        url: accessTokenEndpoint,
        consumerKey,
        consumerSecret,
        token: oauthToken,
        tokenSecret: oauthTokenSecret,
        extraSignatureParams: {
          oauth_verifier: oauthVerifier,
        },
      });

      const accessTokenResponse = await fetch(accessTokenEndpoint, {
        method: 'POST',
        headers: {
          Authorization: accessTokenAuthorization,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          oauth_verifier: oauthVerifier,
        }).toString(),
      });
      const accessTokenText = await accessTokenResponse.text();
      const accessTokenPayload = new URLSearchParams(accessTokenText);
      const accessToken = accessTokenPayload.get('oauth_token')?.trim();
      const accessTokenSecret = accessTokenPayload.get('oauth_token_secret')?.trim();
      const fallbackUserId = accessTokenPayload.get('user_id')?.trim() || undefined;
      const fallbackScreenName = accessTokenPayload.get('screen_name')?.trim() || undefined;

      if (!accessTokenResponse.ok || !accessToken || !accessTokenSecret) {
        console.error(
          '❌ [AuthService] X access token exchange failed:',
          accessTokenResponse.status,
          accessTokenText
        );
        return null;
      }

      const verifyEndpoint = 'https://api.x.com/1.1/account/verify_credentials.json';
      const queryParams = {
        include_email: 'true',
        skip_status: 'true',
        include_entities: 'false',
      };
      const verifyUrl = `${verifyEndpoint}?${new URLSearchParams(queryParams).toString()}`;
      const verifyAuthorization = buildOAuth1AuthorizationHeader({
        method: 'GET',
        url: verifyEndpoint,
        consumerKey,
        consumerSecret,
        token: accessToken,
        tokenSecret: accessTokenSecret,
        extraSignatureParams: queryParams,
      });

      const verifyResponse = await fetch(verifyUrl, {
        headers: {
          Authorization: verifyAuthorization,
        },
      });

      let userInfo: XUserInfo | undefined;
      if (verifyResponse.ok) {
        const verifyPayload = (await verifyResponse.json()) as XOAuth1VerifyCredentialsResponse;
        const userId = verifyPayload.id_str?.trim() || fallbackUserId;
        if (userId) {
          userInfo = {
            id: userId,
            name: verifyPayload.name?.trim() || undefined,
            username: verifyPayload.screen_name?.trim() || fallbackScreenName,
            confirmed_email: verifyPayload.email?.trim() || undefined,
            profile_image_url: verifyPayload.profile_image_url_https?.trim() || undefined,
          };
        }
      } else {
        const verifyText = await verifyResponse.text();
        console.warn(
          '⚠️ [AuthService] X verify_credentials lookup failed:',
          verifyResponse.status,
          verifyText
        );
      }

      if (!userInfo?.id && fallbackUserId) {
        userInfo = {
          id: fallbackUserId,
          username: fallbackScreenName,
        };
      }

      return {
        accessToken,
        accessTokenSecret,
        userInfo,
      };
    } catch (error) {
      console.error('❌ [AuthService] Error exchanging X OAuth 1.0a token:', error);
      return null;
    }
  }

  /**
   * Verify Google OAuth access token and get user info
   */
  async verifyGoogleApiAccessToken(accessToken: string): Promise<GoogleUserInfo | null> {
    const cacheKey = googleTokenCacheKey(accessToken);
    const cached = googleTokenCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      googleTokenCache.delete(cacheKey);
      googleTokenCache.set(cacheKey, cached);
      return cached.userInfo;
    }
    googleTokenCache.delete(cacheKey);
    const inFlight = googleTokenVerifications.get(cacheKey);
    if (inFlight) return inFlight;

    const verification = this.fetchGoogleApiUserInfo(accessToken, cacheKey);
    googleTokenVerifications.set(cacheKey, verification);
    return verification.finally(() => googleTokenVerifications.delete(cacheKey));
  }

  private async fetchGoogleApiUserInfo(
    accessToken: string,
    cacheKey: string
  ): Promise<GoogleUserInfo | null> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      // Userinfo answers for a token issued to any Google app. Accept only tokens issued to
      // this deployment's own OAuth clients, or another app's token would sign its user in here.
      const tokenInfoResponse = await fetch('https://oauth2.googleapis.com/tokeninfo', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ access_token: accessToken }).toString(),
      });
      if (!tokenInfoResponse.ok) {
        console.error('Google token audience check failed:', tokenInfoResponse.status, tokenInfoResponse.statusText);
        return null;
      }
      const tokenInfo = (await tokenInfoResponse.json()) as { aud?: unknown; azp?: unknown };
      const audience = typeof tokenInfo.aud === 'string' ? tokenInfo.aud : '';
      const authorizedParty = typeof tokenInfo.azp === 'string' ? tokenInfo.azp : audience;
      if (!audience || !this.googleAccessTokenAudiences.has(audience) ||
          !this.googleAccessTokenAudiences.has(authorizedParty)) {
        console.warn('Google access token rejected: issued to another OAuth client', {
          audience: audience || null,
          authorizedParty: authorizedParty || null,
          configuredClientCount: this.googleAccessTokenAudiences.size,
        });
        return null;
      }

      const response = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        console.error('Google token verification failed:', response.status, response.statusText);
        return null;
      }

      const userInfo = (await response.json()) as GoogleUserInfo;

      // Validate required fields
      if (!userInfo.email || !userInfo.verified_email) {
        console.error('Google user info missing required fields or email not verified');
        return null;
      }

      cacheGoogleTokenVerification(cacheKey, userInfo);
      return userInfo;
    } catch (error) {
      console.error('Error verifying Google token:', error);
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Verify a Gmail-scoped token when the token does not include Google userinfo scopes.
   */
  async verifyGoogleGmailAccessToken(accessToken: string): Promise<GoogleUserInfo | null> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        console.error(
          'Google Gmail profile verification failed:',
          response.status,
          response.statusText
        );
        return null;
      }

      const profile = (await response.json()) as { emailAddress?: string };
      const email = profile.emailAddress?.trim();
      if (!email) {
        console.error('Google Gmail profile response missing emailAddress');
        return null;
      }

      return {
        id: email,
        email,
        verified_email: true,
        given_name: '',
        family_name: '',
        picture: '',
      };
    } catch (error) {
      console.error('Error verifying Google Gmail token:', error);
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Verify a Google ID token and get user identity without requesting Google API scopes.
   */
  async verifyGoogleLoginIdentityToken(
    idToken: string,
    expectedClientIds: string[] = [],
    expectedNonce?: string,
    reportFailure?: (failure: NativeGoogleFailure) => void
  ): Promise<GoogleUserInfo | null> {
    if (expectedNonce !== undefined) {
      try {
        if (!/^[A-Za-z0-9_-]{43}$/.test(expectedNonce) || expectedClientIds.length !== 1 ||
            !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(expectedClientIds[0]) || idToken.length > 32768) { reportFailure?.('google_jwt_input'); return null; }
        const clientId = expectedClientIds[0];
        const {payload} = await jwtVerify(idToken, googleNativeJwks, {
          algorithms: ['RS256'], issuer: ['accounts.google.com', 'https://accounts.google.com'], audience: clientId,
          requiredClaims: ['iss', 'sub', 'aud', 'exp', 'iat', 'nonce', 'email'], maxTokenAge: '10m',
        });
        if (payload.aud !== clientId || payload.azp !== undefined && payload.azp !== clientId ||
            typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) ||
            typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat > Date.now() / 1000 + 60 ||
            typeof payload.nonce !== 'string' || !timingSafeEqual(createHash('sha256').update(payload.nonce).digest(), createHash('sha256').update(expectedNonce).digest()) ||
            typeof payload.sub !== 'string' || !payload.sub || typeof payload.email !== 'string' ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email) ||
            !(payload.email_verified === true || payload.email_verified === 'true')) { reportFailure?.('google_identity_claims'); return null; }
        return {id: payload.sub, email: payload.email, verified_email: true,
          given_name: typeof payload.given_name === 'string' ? payload.given_name : '',
          family_name: typeof payload.family_name === 'string' ? payload.family_name : '',
          picture: typeof payload.picture === 'string' ? payload.picture : ''};
      } catch (error) {
        // Only fixed enums leave this request. Never serialize JOSE errors/claims.
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        const failures: Record<string, NativeGoogleFailure> = {
          ERR_JWS_SIGNATURE_VERIFICATION_FAILED: 'google_jwt_signature',
          ERR_JWT_EXPIRED: 'google_jwt_expired',
          ERR_JWT_CLAIM_VALIDATION_FAILED: 'google_jwt_claims',
          ERR_JWKS_TIMEOUT: 'google_jwks_unavailable',
          ERR_JWKS_NO_MATCHING_KEY: 'google_jwks_unavailable',
        };
        const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined;
        // Match only fixed runtime categories; the message itself never leaves
        // this catch or reaches logs, callback HTML or native state.
        const message = name === 'TypeError' && error && typeof error === 'object' &&
          'message' in error && typeof error.message === 'string' ? error.message : '';
        const typeFailure: NativeGoogleFailure = /CryptoKey|KeyObject/.test(message) ? 'google_jwt_type_key'
          : /algorithm/i.test(message) ? 'google_jwt_type_algorithm'
          : /AbortSignal|signal/.test(message) ? 'google_jwt_type_signal'
          : /fetch|Request|Response|Headers/.test(message) ? 'google_jwt_type_fetch'
          : /crypto|subtle/.test(message) ? 'google_jwt_type_crypto' : 'google_jwt_type';
        reportFailure?.(typeof code === 'string' && Object.prototype.hasOwnProperty.call(failures, code)
          ? failures[code] : name === 'TypeError' ? typeFailure
            : name === 'NotSupportedError' ? 'google_jwt_unsupported' : 'google_jwt_runtime');
        return null;
      }
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
        { signal: controller.signal }
      );

      if (!response.ok) {
        console.error('Google ID token verification failed:', response.status, response.statusText);
        return null;
      }

      const payload = (await response.json()) as GoogleIdTokenInfoResponse;
      const emailVerified =
        payload.email_verified === true || String(payload.email_verified).toLowerCase() === 'true';
      if (!payload.sub || !payload.email || !emailVerified) {
        console.error('Google ID token missing required identity fields or verified email');
        return null;
      }

      const expectedAudienceSet = new Set(
        expectedClientIds.map(clientId => clientId.trim()).filter(Boolean)
      );
      if (expectedAudienceSet.size > 0 && (!payload.aud || !expectedAudienceSet.has(payload.aud))) {
        console.warn('⚠️ [AuthService] Google ID token audience mismatch', {
          received: payload.aud,
          expectedCount: expectedAudienceSet.size,
        });
        return null;
      }

      const expiresAt = Number(payload.exp) * 1000;
      if (Number.isFinite(expiresAt) && Date.now() >= expiresAt) {
        console.warn('⚠️ [AuthService] Google ID token expired', { expiresAt });
        return null;
      }

      return {
        id: payload.sub,
        email: payload.email,
        verified_email: true,
        given_name: payload.given_name ?? '',
        family_name: payload.family_name ?? '',
        picture: payload.picture ?? '',
        loginAudience: payload.aud,
        loginAuthorizedParty: payload.azp,
      };
    } catch (error) {
      console.error('Error verifying Google ID token:', error);
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Create a new session for a user
   */
  async createSession(user: User, options: {
    persistentNative?: boolean;
    renewSession?: SessionRenewal;
    legacyOAuthExchange?: boolean;
    principal?: SessionPrincipal;
  } = {}): Promise<AuthSession> {
    // Every session, browser or native, lasts until sign-out. Only callers that
    // must bound a session to an external identity token opt out explicitly.
    const previous = options.renewSession;
    if (previous && (previous.userId !== user.id || previous.email.toLowerCase() !== user.email.toLowerCase())) {
      throw new Error('Session renewal account mismatch');
    }
    const previousId = previous?.sessionId;
    if (previousId && await this.sessionIsRevoked(previousId, { throwOnUnavailable: true })) {
      throw new Error('Session renewal was revoked');
    }
    const persistentNative = previousId ? previousId.startsWith(NATIVE_SESSION_ID_PREFIX) : options.persistentNative !== false;
    const sessionId = previousId || (persistentNative ? NATIVE_SESSION_ID_PREFIX : '') + this.generateSessionId();
    const csrfToken = previous?.csrfToken ?? this.generateCsrfToken();
    const now = new Date();
    const expiresAt = persistentNative
      ? new Date(NATIVE_SESSION_COMPATIBILITY_EXPIRY)
      : new Date(now.getTime() + this.SESSION_DURATION);

    const session: AuthSession = {
      sessionId,
      userId: user.id,
      email: user.email,
      createdAt: previous?.createdAt ?? now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      isValid: true,
      csrfToken,
      passkeyVersion: previous?.passkeyVersion,
      passkeyVerifiedAt: previous?.passkeyVerifiedAt,
      principal: previous ? previous.principal : options.principal,
    };

    if (!this.sessionSigningKey) {
      throw new Error('Session signing key is not configured');
    }

    if (this.passkeyEnv?.PASSKEY_STATE && !this.passkeyEnv.SESSION_AUTHORITY) {
      const cutoff = await accountSessionCutoff(this.passkeyEnv, user.email, previous);
      if ((previous || options.legacyOAuthExchange) && !cutoff.allowed) {
        throw new Error('Session issuance requires a new sign-in');
      }
      session.sessionGeneration = cutoff.generation ?? 'initial';
    }

    if (this.passkeyEnv?.SESSION_AUTHORITY && !previousId) {
      const result = await passkeyRequest(this.passkeyEnv, accountPasskeyId(session.email), '/session', {
        sessionId, expiresAt: expiresAt.getTime(),
      });
      if (!result.ok) throw new Error('Session registration is unavailable');
    }
    // Older workers still require the durable registration. Do not return a
    // persistent session unless both authoritative and legacy admission succeed.
    if (persistentNative && !previousId) {
      await this.sessions.put(NATIVE_SESSION_REGISTRATION_PREFIX + sessionId, '1');
    }

    if (!previousId) await this.observeSession(session);
    cacheSessionValidation(this.sessions, session);
    if (!previousId) this.newSessionTokenRecords.add(sessionId);
    if (this.newSessionTokenRecords.size > 32) this.newSessionTokenRecords.delete(this.newSessionTokenRecords.values().next().value!);

    console.log('✅ [AuthService] Created session:', {
      sessionId: sessionId.substring(0, 8) + '...',
      userId: user.id,
      expiresAt: session.expiresAt,
    });

    return session;
  }

  toSessionCookieValue(session: AuthSession): string {
    return this.signSession(session);
  }

  toBrowserTransferSessionCookieValue(session: AuthSession): string {
    return this.signSession(session);
  }

  private async observeSession(session: AuthSession) {
    const env = this.passkeyEnv;
    if (!env?.PASSKEY_STATE || !this.sessionActivity) return;
    let records = sessionActivityRecorded.get(this.sessions);
    if (!records) {
      records = new Map();
      sessionActivityRecorded.set(this.sessions, records);
    }
    const startedAt = Date.now();
    if (startedAt - (records.get(session.sessionId) ?? 0) < SESSION_ACTIVITY_INTERVAL_MS) return;
    if (records.size >= 4096) records.delete(records.keys().next().value!);
    records.set(session.sessionId, startedAt);
    try {
      const result = await passkeyRequest(env, accountPasskeyId(session.email), '/session/activity', {
        sessionId: session.sessionId, generation: session.sessionGeneration,
        observation: { ...this.sessionActivity, createdAt: session.createdAt, expiresAt: session.expiresAt },
      });
      if (result.ok) return;
    } catch { /* A missing observation must not prevent sign-in. */ }
    if (records.get(session.sessionId) === startedAt) records.delete(session.sessionId);
  }

  private async timeSessionRead<T>(phase: keyof SessionValidationTiming, read: () => Promise<T>): Promise<T> {
    if (!this.sessionTiming) return read();
    const startedAt = performance.now();
    try {
      return await read();
    } finally {
      this.sessionTiming[phase] = Math.round(performance.now() - startedAt);
    }
  }

  /**
   * Validate a session cookie and get session info
   */
  async validateSession(
    sessionId: string,
    options: {
      throwOnUnavailable?: boolean;
      allowUnverifiedPasskey?: boolean;
      readPasskeyPolicy?: (session: AuthSession) => Promise<Pick<AccountPasskeyPolicy, 'allowed' | 'sessionValid' | 'sessionAllowed'>>;
    } = {}
  ): Promise<AuthSession | null> {
    if (!sessionId) {
      return null;
    }

    const signedSession = this.verifySignedSession(sessionId);
    if (!signedSession) {
      return null;
    }
    // Only the full default check is held, and only within one Staging/Dev channel socket.
    const environment = this.passkeyEnv?.ENVIRONMENT;
    const holdable = !options.allowUnverifiedPasskey && !options.readPasskeyPolicy;
    if (holdable) {
      const held = heldChannelSession<AuthSession>(environment, sessionId);
      if (held) {
        if (this.sessionTiming) this.sessionTiming.held = 1;
        return { ...held };
      }
    }
    const authority = this.passkeyEnv?.SESSION_AUTHORITY;
    if (authority) {
      // These fresh reads are independent: run them together, where each used to wait for
      // the last (about 0.3 s per request on Staging). Results are still applied in the
      // original order, and a read that fails matters only where the sequence reached it.
      const settled = (read: Promise<unknown>) => read.then(value => ({ value }), (error: unknown) => ({ error }));
      const [parent, account, revoked] = await Promise.all([
        settled(this.timeSessionRead('revocation', () => this.handoffParentRevoked(signedSession))),
        settled(this.timeSessionRead('authority', () => readAccountSession(authority, signedSession.sessionId))),
        settled(this.timeSessionRead('revocation', () =>
          this.isSessionRevoked(signedSession.sessionId, { throwOnUnavailable: true }))),
      ]);
      const result = <T>(read: { value?: unknown; error?: unknown }): T => {
        if ('error' in read) throw read.error;
        return read.value as T;
      };
      if (result<boolean>(parent)) {
        evictSessionValidation(this.sessions, signedSession.sessionId);
        return null;
      }
      const current = result<Awaited<ReturnType<typeof readAccountSession>>>(account);
      if (!current) return null;
      if (!options.allowUnverifiedPasskey && current.passkey_version &&
          current.passkey_version !== signedSession.passkeyVersion &&
          current.enrolling_session_id !== signedSession.sessionId) return null;
      if (result<boolean>(revoked)) {
        evictSessionValidation(this.sessions, signedSession.sessionId);
        return null;
      }
      if (!options.allowUnverifiedPasskey) await this.observeSession(signedSession);
      if (holdable) holdChannelSession(environment, sessionId, signedSession);
      return signedSession;
    }
    const observation = this.passkeyEnv && !options.allowUnverifiedPasskey && this.sessionActivity ? {
      ...this.sessionActivity, createdAt: signedSession.createdAt, expiresAt: signedSession.expiresAt,
    } : undefined;
    const readPolicy = options.readPasskeyPolicy;
    const env = this.passkeyEnv;
    const policyRead = () => this.timeSessionRead('passkeyPolicy', () => readPolicy
      ? readPolicy(signedSession)
      : accountPasskeyPolicy(env!, signedSession.email, signedSession, observation));
    // The revocation and passkey-policy reads are independent; run them together unless the
    // policy read also records activity, which must wait until the session is known current.
    // Results are applied in the original order either way.
    const settled = <T>(read: Promise<T>) => read.then(value => ({ value }), (error: unknown) => ({ error, value: undefined as T }));
    const outcome = <T>(read: { value: T; error?: unknown }): T => {
      if ('error' in read) throw read.error;
      return read.value;
    };
    const early = env && !observation ? settled(policyRead()) : undefined;
    const [parent, own] = await Promise.all([
      settled(this.timeSessionRead('revocation', () => this.handoffParentRevoked(signedSession))),
      settled(this.timeSessionRead('revocation', () => this.sessionIsRevoked(signedSession.sessionId, options))),
    ]);
    if (outcome(parent) || outcome(own)) {
      evictSessionValidation(this.sessions, signedSession.sessionId);
      return null;
    }
    if (env) {
      const policy = outcome(await (early ?? settled(policyRead())));
      if (policy.sessionValid === false || policy.sessionAllowed === false ||
          (!options.allowUnverifiedPasskey && !policy.allowed)) return null;
    }
    const cachedSigned = readCachedSessionValidation(
      this.sessions,
      signedSession.sessionId,
      Date.now()
    );
    if (cachedSigned) {
      logAuthorizationKvMetric('isolate');
      if (holdable) holdChannelSession(environment, sessionId, signedSession);
      return signedSession;
    }
    cacheSessionValidation(this.sessions, signedSession);
    if (holdable) holdChannelSession(environment, sessionId, signedSession);
    return signedSession;
  }

  async sessionIsRevoked(sessionId: string, options: { throwOnUnavailable?: boolean } = {}): Promise<boolean> {
    const canonicalSessionId = this.canonicalSessionId(sessionId);
    if (this.passkeyEnv?.SESSION_AUTHORITY) {
      return !(await readAccountSession(this.passkeyEnv.SESSION_AUTHORITY, canonicalSessionId)) ||
        await this.isSessionRevoked(canonicalSessionId, { throwOnUnavailable: true });
    }
    if (canonicalSessionId.startsWith(NATIVE_SESSION_ID_PREFIX)) {
      // Sign-out writes the revoke marker checked below, so a short edge cache
      // here cannot keep a signed-out session alive.
      return !(await this.sessions.get(NATIVE_SESSION_REGISTRATION_PREFIX + canonicalSessionId, {
        type: 'text', cacheTtl: SESSION_REVOKE_CACHE_TTL_SECONDS,
      } as any))
        || await this.isSessionRevoked(canonicalSessionId, { throwOnUnavailable: true });
    }
    return this.isSessionRevoked(canonicalSessionId, options);
  }

  /** A browser copy ends with the app sign-in it came from (sign-out, Sessions list, account deletion). */
  private async handoffParentRevoked(session: AuthSession): Promise<boolean> {
    return Boolean(session.handoffFrom) &&
      await this.sessionIsRevoked(session.handoffFrom!, { throwOnUnavailable: true });
  }

  /**
   * A browser handed a sign-in by an app (`aglit console`, mobile web views) gets
   * its own session. It must never carry the app's session id: signing out in
   * that browser would revoke the app's sign-in on its computer.
   */
  async createBrowserHandoffSession(parent: AuthSession): Promise<AuthSession> {
    if (parent.handoffFrom) return parent;
    // A browser copy keeps normal browser expiry, even when the app's own sign-in is persistent.
    const child = await this.createSession({ id: parent.userId, email: parent.email } as User, {
      persistentNative: false,
      principal: parent.principal,
    });
    child.passkeyVersion = parent.passkeyVersion;
    child.passkeyVerifiedAt = parent.passkeyVerifiedAt;
    child.handoffFrom = parent.sessionId;
    console.log('✅ [AuthService] Browser handoff session:', {
      sessionId: child.sessionId.substring(0, 8) + '...',
      from: parent.sessionId.substring(0, 8) + '...',
    });
    return child;
  }

  /** Why validateSession returned null for this token, for the 401 body and logs. */
  async explainSessionRejection(token: string): Promise<{ reason: string; message: string; at?: string }> {
    const result = (reason: string, at?: string) => ({ reason, message: describeSessionRejection(reason), ...(at ? { at } : {}) });
    const signed = this.verifySignedSession(token);
    if (!signed) return result('session_signature_invalid');
    const id = this.canonicalSessionId(signed.sessionId);
    try {
      if (await this.handoffParentRevoked(signed)) return result('parent_signed_out');
      const marker = await this.sessions.get(SESSION_REVOKE_PREFIX + id, 'text');
      if (marker) {
        let recorded: { reason?: string; at?: string } = {};
        try { recorded = JSON.parse(marker); } catch { /* legacy '1' marker */ }
        return result(recorded.reason && SESSION_REJECTION_MESSAGES[recorded.reason] ? recorded.reason : 'unspecified', recorded.at);
      }
      if (this.passkeyEnv?.SESSION_AUTHORITY
        ? !(await readAccountSession(this.passkeyEnv.SESSION_AUTHORITY, id))
        : id.startsWith(NATIVE_SESSION_ID_PREFIX) && !(await this.sessions.get(NATIVE_SESSION_REGISTRATION_PREFIX + id, 'text')))
        return result('session_not_registered');
    } catch { /* fall through to the policy reason */ }
    return result('session_policy_rejected');
  }

  /**
   * Invalidate a session (logout). Every caller names why; the reason is kept in
   * the revoke marker so the signed-out device can show it.
   */
  async invalidateSession(
    sessionId: string,
    reason: SessionRevocationReason = 'unspecified',
    context: { by?: string } = {}
  ): Promise<boolean> {
    if (!sessionId) {
      return false;
    }

    try {
      const canonicalSessionId = this.canonicalSessionId(sessionId);
      evictSessionValidation(this.sessions, canonicalSessionId);
      forgetChannelSessions();
      if (this.passkeyEnv?.SESSION_AUTHORITY) {
        await revokeAccountSession(this.passkeyEnv.SESSION_AUTHORITY, canonicalSessionId);
        // Complete the existing legacy revoke/cache path too; older workers
        // must reject this session, and a failed mirror cannot report success.
      }
      rememberIsolateRevokeCheck(canonicalSessionId, {
        revoked: true,
        originCheckedAt: Date.now(),
      });
      await writeSharedRevokeState(canonicalSessionId, true);
      const persistentNative = canonicalSessionId.startsWith(NATIVE_SESSION_ID_PREFIX);
      const marker = JSON.stringify({ reason, at: new Date().toISOString(), ...(context.by ? { by: context.by.slice(0, 160) } : {}) });
      if (persistentNative) {
        await this.sessions.put(SESSION_REVOKE_PREFIX + canonicalSessionId, marker);
        await this.sessions.delete(NATIVE_SESSION_REGISTRATION_PREFIX + canonicalSessionId);
        await this.sessions.delete(this.SESSION_TOKEN_PREFIX + canonicalSessionId);
      } else {
        await Promise.all([
          this.sessions.delete(this.SESSION_TOKEN_PREFIX + canonicalSessionId),
          this.sessions.put(SESSION_REVOKE_PREFIX + canonicalSessionId, marker, {
            expirationTtl: Math.floor(this.SESSION_DURATION / 1000),
          }),
        ]);
      }
      console.warn('[AuthService] Session revoked', {
        sessionId: canonicalSessionId.substring(0, 8) + '...',
        reason,
        ...(context.by ? { by: context.by.slice(0, 160) } : {}),
      });
      return true;
    } catch (error) {
      console.error('Error invalidating session:', error);
      return false;
    }
  }

  /**
   * Generate secure session cookie options
   */
  getSecureCookieOptions(
    options: {
      domain?: string;
      secure?: boolean;
      sameSite?: 'Lax' | 'Strict' | 'None';
      maxAgeSeconds?: number;
      httpOnly?: boolean;
    } = {}
  ): string {
    const { domain, secure = true, sameSite = 'Lax', maxAgeSeconds, httpOnly = true } = options;
    const maxAge =
      typeof maxAgeSeconds === 'number' ? maxAgeSeconds : PERSISTENT_SESSION_COOKIE_MAX_AGE_SECONDS;

    const parts: string[] = [];
    if (httpOnly) {
      parts.push('HttpOnly');
    }
    if (secure) {
      parts.push('Secure');
    }
    parts.push(`SameSite=${sameSite}`);
    parts.push(`Max-Age=${maxAge}`);
    if (domain && domain.trim().length > 0) {
      parts.push(`Domain=${domain}`);
    }
    parts.push('Path=/');
    return parts.join('; ');
  }

  getCsrfCookieOptions(
    options: {
      domain?: string;
      secure?: boolean;
      sameSite?: 'Lax' | 'Strict' | 'None';
      maxAgeSeconds?: number;
    } = {}
  ): string {
    return this.getSecureCookieOptions({
      ...options,
      httpOnly: false,
      sameSite: options.sameSite ?? 'Strict',
    });
  }

  /**
   * Extract session ID from cookie string
   */
  extractSessionFromCookie(cookieHeader: string | null): string | null {
    if (!cookieHeader) {
      return null;
    }

    const pattern = new RegExp(`(?:^|;\\s*)${this.SESSION_COOKIE_NAME}=([^;]+)`);
    const match = cookieHeader.match(pattern);
    if (!match?.[1]) {
      return null;
    }
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }

  extractCsrfFromCookie(cookieHeader: string | null): string | null {
    if (!cookieHeader) {
      return null;
    }

    const pattern = new RegExp(`(?:^|;\\s*)${this.CSRF_COOKIE_NAME}=([^;]+)`);
    const match = cookieHeader.match(pattern);
    return match ? decodeURIComponent(match[1]) : null;
  }

  getSessionCookieName(): string {
    return this.SESSION_COOKIE_NAME;
  }

  getCsrfCookieName(): string {
    return this.CSRF_COOKIE_NAME;
  }

  validateCsrfToken(
    expected: string | null | undefined,
    provided: string | null | undefined
  ): boolean {
    if (!expected || !provided) {
      return false;
    }
    return expected === provided;
  }

  async storeSessionTokens(
    sessionId: string,
    tokens: {
      accessToken?: string;
      refreshToken?: string;
      expiresInSeconds?: number;
      expiresAt?: string;
    }
  ): Promise<void> {
    if (!tokens.accessToken && !tokens.refreshToken) {
      return;
    }
    const record: SessionTokenRecord = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };

    const expiresAt = tokens.expiresAt
      ? new Date(tokens.expiresAt)
      : typeof tokens.expiresInSeconds === 'number'
        ? new Date(Date.now() + tokens.expiresInSeconds * 1000)
        : null;

    if (expiresAt) {
      record.expiresAt = expiresAt.toISOString();
    }

    const ttlMillis = expiresAt ? expiresAt.getTime() - Date.now() : this.SESSION_DURATION;
    const ttlSeconds = Math.max(1, Math.floor(ttlMillis / 1000));
    const canonicalSessionId = this.canonicalSessionId(sessionId);

    // Session sync often repeats identical OAuth material and the same absolute
    // expiry. Keep the existing expiry instead of issuing a paid no-op write.
    // Read shared state: an isolate's old token must never mask a rotation/logout.
    const key = `${this.SESSION_TOKEN_PREFIX}${canonicalSessionId}`;
    try {
      // A freshly generated random session cannot have a token record yet. Its
      // first login write keeps the existing single-storage-operation path.
      const previous = this.newSessionTokenRecords.delete(canonicalSessionId)
        ? null : await this.sessions.get<SessionTokenRecord>(key, 'json');
      if (previous && previous.accessToken === record.accessToken &&
          previous.refreshToken === record.refreshToken && previous.expiresAt === record.expiresAt &&
          expiresAt && expiresAt.getTime() > Date.now()) return;
    } catch { /* Preserve persistence when the optimization read is unavailable. */ }
    await this.sessions.put(
      key,
      JSON.stringify(record),
      {
        expirationTtl: ttlSeconds,
      }
    );
  }

  async getSessionTokens(sessionId: string): Promise<SessionTokenRecord | null> {
    const canonicalSessionId = this.canonicalSessionId(sessionId);
    const data = await this.sessions.get(
      `${this.SESSION_TOKEN_PREFIX}${canonicalSessionId}`,
      'text'
    );
    if (!data) {
      return null;
    }
    try {
      const record = JSON.parse(data) as SessionTokenRecord;
      return record;
    } catch (error) {
      console.error('❌ [AuthService] Failed to parse session tokens:', error);
      await this.sessions.delete(`${this.SESSION_TOKEN_PREFIX}${canonicalSessionId}`);
      return null;
    }
  }

  private emailSessionRefreshStorageKey(token: string): string {
    return `${this.EMAIL_SESSION_REFRESH_PREFIX}${createHash('sha256').update(token).digest('hex')}`;
  }

  async createEmailSessionRefreshToken(session: SessionRenewal): Promise<{ refreshToken: string; expiresAt: string }> {
    const refreshToken = `aglit_email_refresh_${randomBytes(32).toString('hex')}`;
    const expiresAt = new Date(Date.now() + this.EMAIL_SESSION_REFRESH_DURATION).toISOString();
    const record: EmailSessionRefreshRecord = {
      userId: session.userId,
      email: session.email.trim().toLowerCase(),
      expiresAt,
      sessionId: session.sessionId,
      sessionGeneration: session.sessionGeneration,
      createdAt: session.createdAt,
      principal: session.principal,
    };
    await this.sessions.put(
      this.emailSessionRefreshStorageKey(refreshToken),
      JSON.stringify(record),
      { expirationTtl: Math.floor(this.EMAIL_SESSION_REFRESH_DURATION / 1000) }
    );
    return { refreshToken, expiresAt };
  }

  async consumeEmailSessionRefreshToken(refreshToken: string, sessionToken?: string): Promise<SessionRenewal | null> {
    const normalized = refreshToken.trim();
    if (!normalized.startsWith('aglit_email_refresh_')) {
      return null;
    }
    const storageKey = this.emailSessionRefreshStorageKey(normalized);
    const raw = await this.sessions.get(storageKey, 'text');
    if (!raw) {
      return null;
    }
    let record: EmailSessionRefreshRecord;
    try {
      record = JSON.parse(raw) as EmailSessionRefreshRecord;
    } catch {
      await this.sessions.delete(storageKey);
      return null;
    }
    if (
      !record.userId ||
      !record.email ||
      !Number.isFinite(Date.parse(record.expiresAt)) ||
      Date.parse(record.expiresAt) <= Date.now()
    ) {
      await this.sessions.delete(storageKey);
      return null;
    }
    let proof: SessionRenewal = { ...record, sessionId: record.sessionId ?? '' };
    if (sessionToken && record.sessionId) {
      const session = await this.validateSession(sessionToken, { throwOnUnavailable: true });
      if (session?.sessionId === record.sessionId && session.userId === record.userId &&
          session.email.toLowerCase() === record.email) {
        proof = { ...session, sessionGeneration: record.sessionGeneration };
      }
    }
    if (proof.sessionId && await this.sessionIsRevoked(proof.sessionId, { throwOnUnavailable: true })) return null;
    if (this.passkeyEnv?.PASSKEY_STATE && !this.passkeyEnv.SESSION_AUTHORITY &&
        !(await accountSessionCutoff(this.passkeyEnv, record.email, proof)).allowed) return null;
    await this.sessions.delete(storageKey);
    return proof;
  }

  async invalidateEmailSessionRefreshToken(refreshToken: string): Promise<void> {
    const normalized = refreshToken.trim();
    if (!normalized.startsWith('aglit_email_refresh_')) {
      return;
    }
    await this.sessions.delete(this.emailSessionRefreshStorageKey(normalized));
  }

  private hashSpoofToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private spoofTokenStorageKey(token: string): string {
    return `${this.SPOOF_TOKEN_PREFIX}${this.hashSpoofToken(token)}`;
  }

  async createSpoofToken(input: {
    actorUserId: string;
    actorEmail: string;
    actorSessionId?: string | null;
    subjectUserId: string;
    subjectEmail: string;
    subjectFirstName?: string;
    subjectLastName?: string;
    subjectPicture?: string;
    expiresAt?: string;
  }): Promise<{ token: string; record: SpoofTokenRecord }> {
    const issuedAt = new Date();
    const resolvedExpiresAt = input.expiresAt
      ? new Date(input.expiresAt)
      : new Date(issuedAt.getTime() + this.SPOOF_TOKEN_DURATION);
    const token = `aglit_spoof_${randomBytes(32).toString('hex')}`;
    const record: SpoofTokenRecord = {
      tokenId: randomBytes(16).toString('hex'),
      actorUserId: input.actorUserId,
      actorEmail: input.actorEmail.trim().toLowerCase(),
      actorSessionId: input.actorSessionId ?? null,
      subjectUserId: input.subjectUserId,
      subjectEmail: input.subjectEmail.trim().toLowerCase(),
      ...(input.subjectFirstName ? { subjectFirstName: input.subjectFirstName } : {}),
      ...(input.subjectLastName ? { subjectLastName: input.subjectLastName } : {}),
      ...(input.subjectPicture ? { subjectPicture: input.subjectPicture } : {}),
      issuedAt: issuedAt.toISOString(),
      expiresAt: resolvedExpiresAt.toISOString(),
    };
    const ttlSeconds = Math.max(
      1,
      Math.floor((resolvedExpiresAt.getTime() - issuedAt.getTime()) / 1000)
    );
    await this.sessions.put(this.spoofTokenStorageKey(token), JSON.stringify(record), {
      expirationTtl: ttlSeconds,
    });
    return { token, record };
  }

  async validateSpoofToken(token: string): Promise<SpoofTokenRecord | null> {
    const normalized = typeof token === 'string' ? token.trim() : '';
    if (!normalized.startsWith('aglit_spoof_')) {
      return null;
    }
    const data = await this.sessions.get(this.spoofTokenStorageKey(normalized), 'text');
    if (!data) {
      return null;
    }
    try {
      const record = JSON.parse(data) as SpoofTokenRecord;
      if (typeof record.actorSessionId === 'string' && record.actorSessionId.trim().length > 0) {
        if (await this.sessionIsRevoked(record.actorSessionId.trim())) {
          await this.invalidateSpoofToken(normalized);
          return null;
        }
      }
      if (this.passkeyEnv && (await accountPasskeyPolicy(this.passkeyEnv, record.actorEmail)).enabled &&
          (!record.actorSessionId || !await this.validateSession(record.actorSessionId, { throwOnUnavailable: true }))) return null;
      const expiresAt = new Date(record.expiresAt);
      if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
        await this.invalidateSpoofToken(normalized);
        return null;
      }
      return record;
    } catch (error) {
      console.error('❌ [AuthService] Failed to parse spoof token record:', error);
      await this.invalidateSpoofToken(normalized);
      return null;
    }
  }

  async invalidateSpoofToken(token: string): Promise<void> {
    const normalized = typeof token === 'string' ? token.trim() : '';
    if (!normalized.startsWith('aglit_spoof_')) {
      return;
    }
    await this.sessions.delete(this.spoofTokenStorageKey(normalized));
  }

  /**
   * Clean up expired sessions (maintenance function)
   */
  async cleanupExpiredSessions(): Promise<number> {
    // Note: KV automatically handles TTL expiration, but this could be used
    // for additional cleanup logic if needed
    console.log('🧹 [AuthService] Session cleanup completed (handled by KV TTL)');
    return 0;
  }

  private encodeSessionSegment(value: string): string {
    return Buffer.from(value, 'utf8').toString('base64url');
  }

  private decodeSessionSegment(value: string): string {
    return Buffer.from(value, 'base64url').toString('utf8');
  }

  private canonicalSessionId(sessionId: string): string {
    return this.verifySignedSession(sessionId)?.sessionId ?? sessionId;
  }

  private signSession(session: AuthSession): string {
    if (!this.sessionSigningKey) {
      throw new Error('Session signing key is not configured');
    }
    const payload = this.encodeSessionSegment(
      JSON.stringify({
        sid: session.sessionId,
        uid: session.userId,
        email: session.email,
        iat: session.createdAt,
        exp: session.expiresAt,
        csrf: session.csrfToken,
        pk: session.passkeyVersion,
        pkat: session.passkeyVerifiedAt,
        sg: session.sessionGeneration,
        principal: session.principal,
        hf: session.handoffFrom,
      })
    );
    const signature = createHmac('sha256', this.sessionSigningKey)
      .update(payload)
      .digest('base64url');
    return `${SIGNED_SESSION_PREFIX}${payload}.${signature}`;
  }

  private verifySignedSession(token: string): AuthSession | null {
    if (!this.sessionSigningKey || !token.startsWith(SIGNED_SESSION_PREFIX)) {
      return null;
    }
    const signed = token.slice(SIGNED_SESSION_PREFIX.length);
    const separator = signed.lastIndexOf('.');
    if (separator <= 0) {
      return null;
    }
    const payload = signed.slice(0, separator);
    const signature = signed.slice(separator + 1);
    const expected = createHmac('sha256', this.sessionSigningKey)
      .update(payload)
      .digest('base64url');
    const signatureBytes = Buffer.from(signature);
    const expectedBytes = Buffer.from(expected);
    if (
      signatureBytes.length !== expectedBytes.length ||
      !timingSafeEqual(signatureBytes, expectedBytes)
    ) {
      return null;
    }
    try {
      const parsed = JSON.parse(this.decodeSessionSegment(payload)) as {
        sid?: string;
        uid?: string;
        email?: string;
        iat?: string;
        exp?: string;
        csrf?: string;
        pk?: string;
        pkat?: string;
        sg?: string;
        principal?: unknown;
        hf?: string;
      };
      if (
        !parsed.sid ||
        !parsed.uid ||
        !parsed.email ||
        !parsed.iat ||
        !parsed.exp ||
        !parsed.csrf
      ) {
        return null;
      }
      const session: AuthSession = {
        sessionId: parsed.sid,
        userId: parsed.uid,
        email: parsed.email,
        createdAt: parsed.iat,
        expiresAt: parsed.exp,
        isValid: true,
        csrfToken: parsed.csrf,
        passkeyVersion: parsed.pk,
        passkeyVerifiedAt: parsed.pkat,
        sessionGeneration: parsed.sg,
        principal: parsed.principal === 'human' ? 'human' :
          isComputerSessionPrincipal(parsed.principal) ? parsed.principal : undefined,
        ...(typeof parsed.hf === 'string' && parsed.hf ? { handoffFrom: parsed.hf } : {}),
      };
      return isUsableSessionValidation(session, Date.now()) ? session : null;
    } catch {
      return null;
    }
  }

  private async isSessionRevoked(
    sessionId: string,
    options: { throwOnUnavailable?: boolean } = {}
  ): Promise<boolean> {
    try {
      const canonicalSessionId = this.canonicalSessionId(sessionId);
      if (this.passkeyEnv?.ENVIRONMENT === 'development' || this.passkeyEnv?.ENVIRONMENT === 'staging') {
        // The private OpenOrange environments share one engine for the Cache API
        // and KV. Read the authoritative marker without a separate cache actor.
        if (isolateRevokeChecks.get(canonicalSessionId)?.revoked) return true;
        return Boolean(await this.sessions.get(SESSION_REVOKE_PREFIX + canonicalSessionId, 'text'));
      }
      const local = isolateRevokeChecks.get(canonicalSessionId);
      if (local?.revoked) {
        return true;
      }
      const shared = await readSharedRevokeState(canonicalSessionId);
      if (shared != null) {
        rememberIsolateRevokeCheck(canonicalSessionId, {
          revoked: shared,
          originCheckedAt: Date.now(),
        });
        return shared;
      }
      if (
        local &&
        !local.revoked &&
        Date.now() - local.originCheckedAt < ISOLATE_ORIGIN_REVOKE_RECHECK_MS
      ) {
        return false;
      }
      const revoked = await this.sessions.get(`${SESSION_REVOKE_PREFIX}${canonicalSessionId}`, {
        type: 'text',
        cacheTtl: SESSION_REVOKE_CACHE_TTL_SECONDS,
      } as any);
      const isRevoked = Boolean(revoked);
      rememberIsolateRevokeCheck(canonicalSessionId, {
        revoked: isRevoked,
        originCheckedAt: Date.now(),
      });
      await writeSharedRevokeState(canonicalSessionId, isRevoked);
      return isRevoked;
    } catch (error) {
      if (options.throwOnUnavailable) {
        throw error;
      }
      return false;
    }
  }

  /**
   * Generate a cryptographically secure session ID
   */
  private generateSessionId(): string {
    // Generate 32 random bytes and convert to hex
    const array = new Uint8Array(32);
    crypto.getRandomValues(array);
    return Array.from(array, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  private generateCsrfToken(): string {
    const array = new Uint8Array(32);
    crypto.getRandomValues(array);
    const binary = String.fromCharCode(...array);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  private parseGoogleIdToken(idToken: string, expectedClientId?: string): GoogleUserInfo | null {
    try {
      const segments = idToken.split('.');
      if (segments.length < 2) {
        return null;
      }

      const payloadSegment = segments[1];
      const normalized = payloadSegment.replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
      const decoded = atob(padded);
      const payload = JSON.parse(decoded) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        given_name?: string;
        family_name?: string;
        picture?: string;
        aud?: string;
        exp?: number;
      };

      if (!payload || !payload.email || payload.email_verified !== true || !payload.sub) {
        return null;
      }

      if (expectedClientId && payload.aud && payload.aud !== expectedClientId) {
        console.warn('⚠️ [AuthService] ID token audience mismatch', {
          expected: expectedClientId,
          received: payload.aud,
        });
        return null;
      }

      if (typeof payload.exp === 'number') {
        const expiresAt = payload.exp * 1000;
        if (Number.isFinite(expiresAt) && Date.now() >= expiresAt) {
          console.warn('⚠️ [AuthService] ID token expired', { expiresAt });
          return null;
        }
      }

      return {
        id: payload.sub,
        email: payload.email,
        verified_email: payload.email_verified ?? false,
        given_name: payload.given_name ?? '',
        family_name: payload.family_name ?? '',
        picture: payload.picture ?? '',
      };
    } catch (error) {
      console.warn('⚠️ [AuthService] Failed to parse Google ID token payload', error);
      return null;
    }
  }

  // ==================== Apple Sign In Methods ====================

  /**
   * Verify Apple identity token and extract user info.
   * Apple identity tokens are JWTs signed by Apple's keys.
   * @param expectedClientIds - Can be a single client ID string or array of valid client IDs
   *                            (e.g., Services ID for web, Bundle ID for iOS native)
   */
  async verifyAppleIdentityToken(
    identityToken: string,
    expectedClientIds: string | string[],
    expectedNonce?: string
  ): Promise<AppleUserInfo | null> {
    try {
      // Decode header to get key ID
      const [headerB64] = identityToken.split('.');
      if (!headerB64) {
        console.error('❌ [AuthService] Invalid Apple identity token format');
        return null;
      }

      const header = JSON.parse(this.base64UrlDecode(headerB64)) as { kid?: string; alg?: string };
      if (!header.kid || header.alg !== 'RS256') {
        console.error('❌ [AuthService] Invalid Apple token header', {
          kid: header.kid,
          alg: header.alg,
        });
        return null;
      }

      // Fetch Apple's public keys
      const publicKey = await this.fetchApplePublicKey(header.kid);
      if (!publicKey) {
        console.error('❌ [AuthService] Could not fetch Apple public key for kid:', header.kid);
        return null;
      }

      // Verify signature and decode payload
      const isValid = await this.verifyJWTSignature(identityToken, publicKey);
      if (!isValid) {
        console.error('❌ [AuthService] Apple identity token signature verification failed');
        return null;
      }

      // Decode and validate payload
      const [, payloadB64] = identityToken.split('.');
      const payload = JSON.parse(this.base64UrlDecode(payloadB64!)) as {
        iss?: string;
        aud?: string;
        exp?: number;
        iat?: number;
        sub?: string;
        email?: string;
        email_verified?: boolean | string;
        is_private_email?: boolean | string;
        nonce?: string;
      };

      // Validate issuer
      if (payload.iss !== 'https://appleid.apple.com') {
        console.error('❌ [AuthService] Invalid Apple token issuer:', payload.iss);
        return null;
      }

      // Validate audience (client ID) - accept any of the valid client IDs
      const validIds = Array.isArray(expectedClientIds) ? expectedClientIds : [expectedClientIds];
      if (!payload.aud || !validIds.includes(payload.aud)) {
        console.error('❌ [AuthService] Apple token audience mismatch', {
          expected: validIds,
          received: payload.aud,
        });
        return null;
      }

      if (expectedNonce !== undefined &&
          (!/^[A-Za-z0-9_-]{43}$/.test(expectedNonce) || payload.nonce !== expectedNonce ||
           typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat > Date.now() / 1000 + 60)) return null;

      // Validate expiration
      if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || Date.now() >= payload.exp * 1000) {
        console.error('❌ [AuthService] Apple identity token expired');
        return null;
      }

      // Validate required fields
      if (!payload.sub || !payload.email) {
        console.error('❌ [AuthService] Apple token missing required fields');
        return null;
      }

      const emailVerified = payload.email_verified === true || payload.email_verified === 'true';

      console.log('✅ [AuthService] Apple identity token verified', {
        sub: payload.sub.substring(0, 8) + '...',
        email: payload.email,
        emailVerified,
        matchedClientId: payload.aud,
      });

      return {
        id: payload.sub,
        email: payload.email,
        emailVerified,
        matchedClientId: payload.aud,
      };
    } catch (error) {
      console.error('❌ [AuthService] Error verifying Apple identity token:', error);
      return null;
    }
  }

  /**
   * Exchange Apple authorization code for tokens (for refresh token support)
   */
  async exchangeAppleAuthorizationCode(
    authorizationCode: string,
    clientId: string,
    clientSecret: string,
    redirectUri?: string
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    idToken: string;
    expiresIn: number;
  } | null> {
    try {
      const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code: authorizationCode,
        grant_type: 'authorization_code',
      });
      if (redirectUri) body.set('redirect_uri', redirectUri);

      const response = await fetch('https://appleid.apple.com/auth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('❌ [AuthService] Apple token exchange failed:', response.status, errorText);
        return null;
      }

      const tokenData = (await response.json()) as AppleTokenResponse;

      console.log('✅ [AuthService] Apple authorization code exchanged', {
        hasAccessToken: !!tokenData.access_token,
        hasRefreshToken: !!tokenData.refresh_token,
        hasIdToken: !!tokenData.id_token,
        expiresIn: tokenData.expires_in,
      });

      return {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        idToken: tokenData.id_token,
        expiresIn: tokenData.expires_in,
      };
    } catch (error) {
      console.error('❌ [AuthService] Error exchanging Apple authorization code:', error);
      return null;
    }
  }

  /**
   * Refresh Apple access token using refresh token
   */
  async refreshAppleToken(
    refreshToken: string,
    clientId: string,
    clientSecret: string
  ): Promise<{
    accessToken: string;
    expiresIn: number;
    identity: AppleUserInfo | null;
  } | null> {
    try {
      const response = await fetch('https://appleid.apple.com/auth/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('❌ [AuthService] Apple token refresh failed:', response.status, errorText);
        return null;
      }

      const tokenData = (await response.json()) as AppleTokenResponse;

      console.log('✅ [AuthService] Apple token refreshed', {
        hasAccessToken: !!tokenData.access_token,
        expiresIn: tokenData.expires_in,
      });

      return {
        accessToken: tokenData.access_token,
        expiresIn: tokenData.expires_in,
        identity: tokenData.id_token ? await this.verifyAppleIdentityToken(tokenData.id_token, clientId) : null,
      };
    } catch (error) {
      console.error('❌ [AuthService] Error refreshing Apple token:', error);
      return null;
    }
  }

  /**
   * Generate Apple client secret JWT.
   * Apple requires a JWT signed with your private key as the client_secret.
   */
  async generateAppleClientSecret(
    teamId: string,
    clientId: string,
    keyId: string,
    privateKeyPem: string
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const expiry = now + 15777000; // ~6 months (maximum allowed)

    const header = {
      alg: 'ES256',
      kid: keyId,
    };

    const payload = {
      iss: teamId,
      iat: now,
      exp: expiry,
      aud: 'https://appleid.apple.com',
      sub: clientId,
    };

    const headerB64 = this.base64UrlEncode(JSON.stringify(header));
    const payloadB64 = this.base64UrlEncode(JSON.stringify(payload));
    const signatureInput = `${headerB64}.${payloadB64}`;

    // Import the private key
    const privateKey = await this.importApplePrivateKey(privateKeyPem);

    // Sign with ECDSA P-256 SHA-256
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      new TextEncoder().encode(signatureInput)
    );

    const signatureB64 = this.base64UrlEncode(new Uint8Array(signature));

    return `${signatureInput}.${signatureB64}`;
  }

  // ==================== Apple Helper Methods ====================

  private async fetchApplePublicKey(kid: string): Promise<CryptoKey | null> {
    try {
      const response = await fetch('https://appleid.apple.com/auth/keys');
      if (!response.ok) {
        console.error('❌ [AuthService] Failed to fetch Apple JWKS:', response.status);
        return null;
      }

      const jwks = (await response.json()) as AppleJWKS;
      const jwk = jwks.keys.find(k => k.kid === kid);

      if (!jwk) {
        console.error('❌ [AuthService] Apple public key not found for kid:', kid);
        return null;
      }

      // Import as RSA public key
      return crypto.subtle.importKey(
        'jwk',
        {
          kty: jwk.kty,
          n: jwk.n,
          e: jwk.e,
          alg: jwk.alg,
          use: jwk.use,
        },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify']
      );
    } catch (error) {
      console.error('❌ [AuthService] Error fetching Apple public key:', error);
      return null;
    }
  }

  private async verifyJWTSignature(jwt: string, publicKey: CryptoKey): Promise<boolean> {
    try {
      const parts = jwt.split('.');
      if (parts.length !== 3) return false;

      const [headerB64, payloadB64, signatureB64] = parts;
      const signatureInput = `${headerB64}.${payloadB64}`;
      const signatureBytes = this.base64UrlDecodeToBytes(signatureB64!);

      return crypto.subtle.verify(
        { name: 'RSASSA-PKCS1-v1_5' },
        publicKey,
        signatureBytes.buffer as ArrayBuffer,
        new TextEncoder().encode(signatureInput)
      );
    } catch (error) {
      console.error('❌ [AuthService] JWT signature verification error:', error);
      return false;
    }
  }

  private async importApplePrivateKey(pemKey: string): Promise<CryptoKey> {
    // Remove PEM headers and whitespace
    const pemContents = pemKey
      .replace(/REDACTED PRIVATE KEY/, '')
      .replace(/\s/g, '');

    // Decode base64 to ArrayBuffer
    const binaryString = atob(pemContents);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    // Import as ECDSA P-256 private key
    return crypto.subtle.importKey(
      'pkcs8',
      bytes.buffer,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign']
    );
  }

  private base64UrlEncode(input: string | Uint8Array): string {
    let base64: string;
    if (typeof input === 'string') {
      base64 = btoa(input);
    } else {
      let binary = '';
      for (let i = 0; i < input.length; i++) {
        binary += String.fromCharCode(input[i]);
      }
      base64 = btoa(binary);
    }
    return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
  }

  private base64UrlDecode(input: string): string {
    const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    return atob(padded);
  }

  private base64UrlDecodeToBytes(input: string): Uint8Array {
    const decoded = this.base64UrlDecode(input);
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) {
      bytes[i] = decoded.charCodeAt(i);
    }
    return bytes;
  }
}
