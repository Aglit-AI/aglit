/**
 * Authorization Service - Session management and authentication
 * Handles Google and Apple OAuth verification, session creation, and cookie validation
 */

import type { User } from '@aglit-ai/types';
import type { KVNamespace } from '@cloudflare/workers-types';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { hasAglitInternalAdminAccess } from './company-scope-access-service';

export interface AuthSession {
  sessionId: string;
  userId: string;
  email: string;
  createdAt: string;
  expiresAt: string;
  isValid: boolean;
  csrfToken: string;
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
}

type SessionValidationCacheEntry = {
  session: AuthSession;
  cachedAt: number;
};

// Isolate + Cache API TTL for validated sessions. Logout evicts both layers.
// 1s was effectively a miss on every poll and drove origin KV reads.
const SESSION_VALIDATION_CACHE_TTL_MS = 30_000;
const SIGNED_SESSION_PREFIX = 's1.';
const SESSION_REVOKE_PREFIX = 'session-revoke:';
const SESSION_REVOKE_CACHE_TTL_SECONDS = 60;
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

type SharedSessionValidationCache = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete(request: Request): Promise<boolean>;
};

const getSharedSessionValidationCache = (): SharedSessionValidationCache | null => {
  const cacheStorage = (
    globalThis as typeof globalThis & {
      caches?: { default?: SharedSessionValidationCache };
    }
  ).caches;
  return cacheStorage?.default ?? null;
};

const sharedSessionValidationRequest = (sessionId: string): Request => {
  const digest = createHash('sha256').update(sessionId).digest('hex');
  return new Request(`https://session-validation.internal/${digest}`);
};

const isUsableSessionValidation = (session: AuthSession, now: number): boolean => {
  const recordExpiresAt = Date.parse(session.expiresAt);
  return session.isValid && Number.isFinite(recordExpiresAt) && recordExpiresAt > now;
};

const readSharedSessionValidation = async (
  sessionId: string,
  now: number
): Promise<AuthSession | null> => {
  const cache = getSharedSessionValidationCache();
  if (!cache) return null;
  const request = sharedSessionValidationRequest(sessionId);
  try {
    const response = await cache.match(request);
    if (!response) return null;
    const session = (await response.json()) as AuthSession;
    if (session.sessionId === sessionId && isUsableSessionValidation(session, now)) {
      return session;
    }
    await cache.delete(request);
  } catch (error) {
    console.warn('[AuthService] Shared session cache read failed:', error);
  }
  return null;
};

const cacheSharedSessionValidation = async (session: AuthSession): Promise<void> => {
  const cache = getSharedSessionValidationCache();
  if (!cache || !isUsableSessionValidation(session, Date.now())) return;
  try {
    await cache.put(
      sharedSessionValidationRequest(session.sessionId),
      new Response(JSON.stringify(session), {
        headers: {
          'Cache-Control': `public, max-age=${Math.ceil(SESSION_VALIDATION_CACHE_TTL_MS / 1000)}`,
          'Content-Type': 'application/json',
        },
      })
    );
  } catch (error) {
    console.warn('[AuthService] Shared session cache write failed:', error);
  }
};

const evictSharedSessionValidation = async (sessionId: string): Promise<void> => {
  const cache = getSharedSessionValidationCache();
  if (!cache) return;
  try {
    await cache.delete(sharedSessionValidationRequest(sessionId));
  } catch (error) {
    console.warn('[AuthService] Shared session cache eviction failed:', error);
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

export const createAuthorizationService = (env: {
  USER_SESSIONS: KVNamespace;
  SESSION_HMAC_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
}): AuthorizationService =>
  new AuthorizationService(env.USER_SESSIONS, {
    sessionSigningKey:
      env.SESSION_HMAC_SECRET?.trim() ||
      env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim() ||
      null,
  });

export class AuthorizationService {
  private sessions: KVNamespace;
  private readonly sessionSigningKey: string | null;
  private readonly SESSION_DURATION = 24 * 60 * 60 * 1000; // 24 hours
  private readonly SESSION_COOKIE_NAME = 'aglit_session_id';
  private readonly CSRF_COOKIE_NAME = 'aglit_csrf_token';
  private readonly SESSION_TOKEN_PREFIX = 'session-token:';
  private readonly EMAIL_SESSION_REFRESH_PREFIX = 'email-session-refresh:';
  private readonly EMAIL_SESSION_REFRESH_DURATION = 30 * 24 * 60 * 60 * 1000;
  private readonly SPOOF_TOKEN_PREFIX = 'spoof-token:';
  private readonly SPOOF_TOKEN_DURATION = 8 * 60 * 60 * 1000; // 8 hours

  constructor(sessionsKV: KVNamespace, options: { sessionSigningKey?: string | null } = {}) {
    this.sessions = sessionsKV;
    this.sessionSigningKey = options.sessionSigningKey?.trim() || null;
  }

  /**
   * Exchange Google OAuth authorization code for access token and refresh token (server-side only)
   */
  async exchangeCodeForToken(
    authorizationCode: string,
    clientId: string,
    clientSecret: string,
    redirectUri?: string | null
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
        const errorText = await tokenResponse.text();
        console.error('OAuth token exchange failed:', tokenResponse.status, errorText);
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
        console.error('No access token received from Google');
        return null;
      }

      let userInfo: GoogleUserInfo | null = null;
      if (idToken) {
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
      console.error('Error exchanging authorization code:', error);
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
      if (!microsoftId || !microsoftEmail) {
        console.error(
          '❌ [AuthService] Microsoft user profile missing required id/email fields',
          userPayload
        );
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

      let userInfo: XUserInfo | undefined;
      for (const userFields of [X_USER_FIELDS_WITH_EMAIL, X_USER_FIELDS_FALLBACK]) {
        const userResponse = await fetch(`https://api.x.com/2/users/me?user.fields=${userFields}`, {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        });

        if (userResponse.ok) {
          const userPayload = (await userResponse.json()) as XUserResponse;
          if (userPayload.data?.id?.trim()) {
            userInfo = userPayload.data;
            break;
          }
        } else {
          const errorText = await userResponse.text();
          console.warn(
            '⚠️ [AuthService] X user lookup failed:',
            userResponse.status,
            userFields,
            errorText
          );
        }
      }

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

  async refreshXToken(
    refreshToken: string,
    clientId: string,
    clientSecret?: string
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    scopes?: string[];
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
    expectedClientIds: string[] = []
  ): Promise<GoogleUserInfo | null> {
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
  async createSession(user: User): Promise<AuthSession> {
    const sessionId = this.generateSessionId();
    const csrfToken = this.generateCsrfToken();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.SESSION_DURATION);

    const session: AuthSession = {
      sessionId,
      userId: user.id,
      email: user.email,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      isValid: true,
      csrfToken,
    };

    // Store session in KV with expiration
    const ttl = Math.floor(this.SESSION_DURATION / 1000); // Convert to seconds
    await this.sessions.put(`session:${sessionId}`, JSON.stringify(session), {
      expirationTtl: ttl,
    });

    // KV is eventually consistent. Make a session usable immediately in this
    // isolate and colo so the first navigation (or a second tab) cannot race the
    // write and get redirected back to login.
    cacheSessionValidation(this.sessions, session);
    await cacheSharedSessionValidation(session);

    console.log('✅ [AuthService] Created session:', {
      sessionId: sessionId.substring(0, 8) + '...',
      userId: user.id,
      expiresAt: session.expiresAt,
    });

    return session;
  }

  toSessionCookieValue(session: AuthSession): string {
    if (!this.sessionSigningKey) {
      return session.sessionId;
    }
    return this.signSession(session);
  }

  /**
   * Validate a session cookie and get session info
   */
  async validateSession(
    sessionId: string,
    options: { throwOnUnavailable?: boolean } = {}
  ): Promise<AuthSession | null> {
    if (!sessionId) {
      return null;
    }

    if (this.sessionSigningKey && sessionId.startsWith(SIGNED_SESSION_PREFIX)) {
      const signedSession = this.verifySignedSession(sessionId);
      if (!signedSession) {
        return null;
      }
      const cachedSigned = readCachedSessionValidation(
        this.sessions,
        signedSession.sessionId,
        Date.now()
      );
      if (cachedSigned) {
        logAuthorizationKvMetric('isolate');
        return cachedSigned;
      }
      if (await this.isSessionRevoked(signedSession.sessionId, options)) {
        evictSessionValidation(this.sessions, signedSession.sessionId);
        return null;
      }
      cacheSessionValidation(this.sessions, signedSession);
      await cacheSharedSessionValidation(signedSession);
      return signedSession;
    }

    const cachedSession = readCachedSessionValidation(this.sessions, sessionId, Date.now());
    if (cachedSession) {
      logAuthorizationKvMetric('isolate');
      return cachedSession;
    }

    try {
      const sharedCachedSession = await readSharedSessionValidation(sessionId, Date.now());
      if (sharedCachedSession) {
        cacheSessionValidation(this.sessions, sharedCachedSession);
        logAuthorizationKvMetric('edge');
        return sharedCachedSession;
      }

      const readStoredSession = () =>
        this.sessions.get(`session:${sessionId}`, {
          type: 'text',
          cacheTtlBypass: true,
        } as any);
      let sessionData = await readStoredSession();
      logAuthorizationKvMetric('miss');

      // A single KV read can transiently miss a valid, shared session. Retry
      // once before treating the cookie as unauthenticated and redirecting.
      if (!sessionData) {
        await new Promise(resolve => setTimeout(resolve, 100));
        sessionData = await readStoredSession();
      }

      if (!sessionData) {
        evictSessionValidation(this.sessions, sessionId);
        console.log('❌ [AuthService] Session not found:', sessionId.substring(0, 8) + '...');
        return null;
      }

      let sessionRecord: AuthSession;
      try {
        sessionRecord = JSON.parse(sessionData) as AuthSession;
      } catch (error) {
        evictSessionValidation(this.sessions, sessionId);
        console.error('❌ [AuthService] Failed to parse session JSON:', error);
        await this.sessions.delete(`session:${sessionId}`);
        return null;
      }

      const now = new Date();
      const expiresAt = new Date(sessionRecord.expiresAt);

      if (!sessionRecord.csrfToken) {
        sessionRecord.csrfToken = this.generateCsrfToken();
        const remainingSeconds = Math.max(
          1,
          Math.floor((expiresAt.getTime() - now.getTime()) / 1000)
        );
        await this.sessions.put(`session:${sessionId}`, JSON.stringify(sessionRecord), {
          expirationTtl: remainingSeconds,
        });
      }

      if (now > expiresAt || !sessionRecord.isValid) {
        evictSessionValidation(this.sessions, sessionId);
        console.log('❌ [AuthService] Session expired or invalid:', {
          sessionId: sessionId.substring(0, 8) + '...',
          expired: now > expiresAt,
          valid: sessionRecord.isValid,
        });

        // Clean up expired session
        await this.sessions.delete(`session:${sessionId}`);
        return null;
      }

      console.log('✅ [AuthService] Session validated:', {
        sessionId: sessionId.substring(0, 8) + '...',
        userId: sessionRecord.userId,
      });

      cacheSessionValidation(this.sessions, sessionRecord);
      await cacheSharedSessionValidation(sessionRecord);
      return sessionRecord;
    } catch (error) {
      if (error instanceof Error) {
        console.error('Error validating session:', {
          message: error.message,
          stack: error.stack,
        });
      } else {
        console.error('Error validating session:', error);
      }
      // Authentication boundaries must distinguish an unavailable backing store
      // from a definitively missing or expired session. Returning null for both
      // turns transient KV failures into authoritative 401 responses and causes
      // signed-in browsers to be redirected to login.
      if (options.throwOnUnavailable) {
        throw error;
      }
      return null;
    }
  }

  /**
   * Invalidate a session (logout)
   */
  async invalidateSession(sessionId: string): Promise<boolean> {
    if (!sessionId) {
      return false;
    }

    try {
      evictSessionValidation(this.sessions, sessionId);
      await Promise.all([
        evictSharedSessionValidation(sessionId),
        this.sessions.delete(`session:${sessionId}`),
        this.sessions.delete(`${this.SESSION_TOKEN_PREFIX}${sessionId}`),
        this.sessions.put(`${SESSION_REVOKE_PREFIX}${sessionId}`, '1', {
          expirationTtl: Math.floor(this.SESSION_DURATION / 1000),
        }),
      ]);
      console.log('✅ [AuthService] Session invalidated:', sessionId.substring(0, 8) + '...');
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
      typeof maxAgeSeconds === 'number' ? maxAgeSeconds : Math.floor(this.SESSION_DURATION / 1000);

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

    await this.sessions.put(`${this.SESSION_TOKEN_PREFIX}${sessionId}`, JSON.stringify(record), {
      expirationTtl: ttlSeconds,
    });
  }

  async getSessionTokens(sessionId: string): Promise<SessionTokenRecord | null> {
    const data = await this.sessions.get(`${this.SESSION_TOKEN_PREFIX}${sessionId}`, 'text');
    if (!data) {
      return null;
    }
    try {
      const record = JSON.parse(data) as SessionTokenRecord;
      return record;
    } catch (error) {
      console.error('❌ [AuthService] Failed to parse session tokens:', error);
      await this.sessions.delete(`${this.SESSION_TOKEN_PREFIX}${sessionId}`);
      return null;
    }
  }

  private emailSessionRefreshStorageKey(token: string): string {
    return `${this.EMAIL_SESSION_REFRESH_PREFIX}${createHash('sha256').update(token).digest('hex')}`;
  }

  async createEmailSessionRefreshToken(
    user: Pick<User, 'id' | 'email'>
  ): Promise<{ refreshToken: string; expiresAt: string }> {
    const refreshToken = `aglit_email_refresh_${randomBytes(32).toString('hex')}`;
    const expiresAt = new Date(Date.now() + this.EMAIL_SESSION_REFRESH_DURATION).toISOString();
    const record: EmailSessionRefreshRecord = {
      userId: user.id,
      email: user.email.trim().toLowerCase(),
      expiresAt,
    };
    await this.sessions.put(
      this.emailSessionRefreshStorageKey(refreshToken),
      JSON.stringify(record),
      { expirationTtl: Math.floor(this.EMAIL_SESSION_REFRESH_DURATION / 1000) }
    );
    return { refreshToken, expiresAt };
  }

  async rotateEmailSessionRefreshToken(refreshToken: string): Promise<{
    record: EmailSessionRefreshRecord;
    refreshToken: string;
    expiresAt: string;
  } | null> {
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
    await this.sessions.delete(storageKey);
    const rotated = await this.createEmailSessionRefreshToken({
      id: record.userId,
      email: record.email,
    });
    return { record, ...rotated };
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
      const actorEmail = record.actorEmail.trim().toLowerCase();
      if (!hasAglitInternalAdminAccess(actorEmail)) {
        await this.invalidateSpoofToken(normalized);
        return null;
      }
      if (typeof record.actorSessionId === 'string' && record.actorSessionId.trim().length > 0) {
        const actorSession = await this.validateSession(record.actorSessionId.trim());
        if (!actorSession || actorSession.email.trim().toLowerCase() !== actorEmail) {
          await this.invalidateSpoofToken(normalized);
          return null;
        }
      }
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
      const revoked = await this.sessions.get(`${SESSION_REVOKE_PREFIX}${sessionId}`, {
        type: 'text',
        cacheTtl: SESSION_REVOKE_CACHE_TTL_SECONDS,
      } as any);
      return Boolean(revoked);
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
    expectedClientIds: string | string[]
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

      // Validate expiration
      if (typeof payload.exp === 'number' && Date.now() >= payload.exp * 1000) {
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
    redirectUri: string
  ): Promise<{
    accessToken: string;
    refreshToken?: string;
    idToken: string;
    expiresIn: number;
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
          code: authorizationCode,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        }),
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
