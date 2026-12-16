import {selectedAccountServerOrigin} from '../services/user/account-server-state';
import {accountLoginComputerId, accountServerController, accountSessionRejectionMessage, applicationSessionCredential, currentApplicationAuthorization} from '../services/user/account-server-service';
import {requireLocalSdkHttpAuthorization} from '../middleware/local-sdk-http-authorization';
/**
 * User OAuth Router - OAuth authentication for user management.
 */

import { getAppBaseUrl, getPublicApiBaseUrl } from '../config/remote-config';
import { SuccessTemplates } from '@aglit-ai/types';
import { createDesktopOAuthState } from '../../../../host-setup-shared/src/contracts/desktop-oauth-callback.cjs';
import type { PublicApiRouteInput, PublicApiRouteOutput } from '@aglit-ai/public-api-client';
import type { components as PublicApiComponents } from '@aglit-ai/types/generated/public-api-types';
type PublicOAuthResponse = PublicApiComponents['schemas']['PublicApiCreateUserWithOAuthResponse'];
type PublicRefreshResponse = PublicApiComponents['schemas']['PublicApiRefreshTokenResponse'] & { access_token?: string; expires_in?: number; sessionExpiresAt?: string };
/** Renew the 24h hosted account session once less than this remains (sliding expiry). */
const PUBLIC_API_SESSION_RENEWAL_WINDOW_MS = 12 * 60 * 60 * 1000;
import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import { Request, Response } from 'express';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { FileStorageManager } from '../services/core/file-storage-manager';
// Preserve the existing history-module initialization order.
import '../services/chat/chat-history-service';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../services/core/oauth-storage-schema';
import {
  createBearerAuthHeaders,
  createDesktopPublicApiClient,
  accountSessionRefreshHeaders,
  applyAccountSessionRenewal,
  normalizePublicApiRefreshProvider,
} from '../utils/public-api-client';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { isDesktopRendererRequest } from '../utils/desktop-renderer-request';
import { getInternalAdminEmail, isInternalAdminEmail } from '../utils/internal-admin';
import { sessionAfterPermanentRefreshFailure } from '../services/user/account-session-refresh-failure';

// Cache for validated access tokens to avoid repeated Google API calls
// TTL: 60 seconds (tokens are validated once per minute max)
const TOKEN_VALIDATION_CACHE_TTL_MS = 60_000;
let cachedAccessToken: { token: string; validatedAt: number } | null = null;
const oauthValidationTransportBackoff = new WeakMap<FileStorageManager, { token: string; until: number }>();

// Apple OAuth configuration
const APPLE_CLIENT_ID = process.env.APPLE_CLIENT_ID || 'ai.aglit.signin'; // Services ID from Apple Developer Portal
const APPLE_OAUTH_REDIRECT_URI = process.env.AGLIT_APPLE_OAUTH_REDIRECT_URI || `${getAppBaseUrl()}/auth/apple/callback`;
const FACEBOOK_OAUTH_REDIRECT_URI =
  process.env.AGLIT_FACEBOOK_OAUTH_REDIRECT_URI || `${getAppBaseUrl()}/oauth/callback`;
const GOOGLE_LOGIN_SCOPES = [
  'openid',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/userinfo.email',
];
const GOOGLE_ADDITIONAL_TOOL_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/presentations',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
];
const GOOGLE_WORKSPACE_SCOPES = [...GOOGLE_LOGIN_SCOPES, ...GOOGLE_ADDITIONAL_TOOL_SCOPES];
const GOOGLE_MONITORED_MAILBOX_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
];
const GOOGLE_MONITORED_MAILBOX_WITH_LOGIN_SCOPES = [
  ...GOOGLE_LOGIN_SCOPES,
  ...GOOGLE_MONITORED_MAILBOX_SCOPES,
];
const GOOGLE_GMAIL_SEND_ONLY_SCOPES = ['https://www.googleapis.com/auth/gmail.send'];
const GOOGLE_GMAIL_SEND_WITH_LOGIN_SCOPES = [
  ...GOOGLE_LOGIN_SCOPES,
  ...GOOGLE_GMAIL_SEND_ONLY_SCOPES,
];
type GoogleOAuthCredentialSource = 'login_explicit' | 'workspace_full_access' | 'gmail_send';
const GOOGLE_SCOPE_ALIAS_MAP = new Map<string, string>(
  [...GOOGLE_LOGIN_SCOPES, ...GOOGLE_ADDITIONAL_TOOL_SCOPES].flatMap(scope => {
    const alias = scope.startsWith('https://www.googleapis.com/auth/')
      ? scope.slice('https://www.googleapis.com/auth/'.length)
      : scope;
    return [
      [alias, scope],
      [scope, scope],
    ] as const;
  })
);
const FACEBOOK_LOGIN_SCOPES = ['email', 'public_profile'];
const MICROSOFT_LOGIN_SCOPES = ['openid', 'profile', 'email', 'offline_access', 'User.Read'];
const X_LOGIN_SCOPES = ['users.read', 'users.email', 'offline.access'];
const normalizeScopeList = (value: unknown, fallback: string[] = []): string[] => {
  const parsed = Array.isArray(value)
    ? value
        .filter(scope => typeof scope === 'string')
        .map(scope => scope.trim())
        .filter(Boolean)
    : [];
  const merged = parsed.length > 0 ? parsed : fallback;
  return Array.from(new Set(merged));
};

const hasAllScopes = (grantedScopes: string[], requiredScopes: string[]): boolean => {
  if (requiredScopes.length === 0) {
    return true;
  }
  const granted = new Set(normalizeScopeList(grantedScopes));
  // Gmail accepts gmail.modify for read operations. Treating scope strings as unrelated
  // rejects the managed mailboxes, which are provisioned with modify + send.
  return requiredScopes.every(
    scope =>
      granted.has(scope) ||
      (scope === 'https://www.googleapis.com/auth/gmail.readonly' &&
        granted.has('https://www.googleapis.com/auth/gmail.modify'))
  );
};

const scopesMatchExactly = (left: string[], right: string[]): boolean => {
  const normalizedLeft = normalizeScopeList(left);
  const normalizedRight = normalizeScopeList(right);
  if (normalizedLeft.length !== normalizedRight.length) {
    return false;
  }
  const rightSet = new Set(normalizedRight);
  return normalizedLeft.every(scope => rightSet.has(scope));
};

type GoogleScopeKey = 'login' | 'gsuite';

const buildGoogleScopeKey = (scopes: string[]): GoogleScopeKey =>
  scopesMatchExactly(normalizeScopeList(scopes), GOOGLE_LOGIN_SCOPES) ? 'login' : 'gsuite';

const getRequiredGoogleScopeKey = (requiredScopes: string[]): GoogleScopeKey =>
  buildGoogleScopeKey(requiredScopes);

const normalizeGoogleSessionEmail = (email: string | undefined | null): string =>
  typeof email === 'string' ? email.trim().toLowerCase() : '';

const isPermanentRefreshAuthFailure = (status: number, body: string): boolean => {
  if (status === 400 || status === 401 || status === 403) {
    return true;
  }
  const normalizedBody = body.toLowerCase();
  return normalizedBody.includes('invalid_grant') || normalizedBody.includes('invalid refresh');
};


const verifyGoogleTokenScopes = async (
  accessToken: string
): Promise<{ ok: true; scopes: string[] } | { ok: false; status: number; error: string }> => {
  try {
    const response = await fetch(
      `https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${encodeURIComponent(accessToken)}`,
      {
        signal: createAbortTimeoutSignal(10_000),
      }
    );

    if (!response.ok) {
      const error = await response.text().catch(() => '');
      return {
        ok: false,
        status: response.status,
        error: error || `tokeninfo_failed_${response.status}`,
      };
    }

    const payload = (await response.json().catch(() => ({}))) as { scope?: string };
    return {
      ok: true,
      scopes: normalizeScopeList(payload.scope?.split(/\s+/) ?? []),
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

const toBase64Url = (value: Buffer): string =>
  value.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

const createAbortTimeoutSignal = (timeoutMs: number): AbortSignal | undefined =>
  typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined;

const createPkcePair = (): { verifier: string; challenge: string } => {
  const verifier = toBase64Url(randomBytes(32));
  const challenge = toBase64Url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
};

type MailboxOwner = { key: string; sessionId: string; token: string };
type MailboxGrant = Omit<PublicApiRouteOutput<'/users/me/oauth/google/mailbox'>, 'expiresIn'> & {
  expiresAt: number;
  sessionId: string;
};

interface OAuthRequestSession {
  signupDeclaration?: string;
  state: string;
  redirectUrl?: string;
  createdAt: Date;
  provider?: 'google' | 'facebook' | 'x' | 'microsoft' | 'apple';
  oauthRedirectUri?: string;
  mailbox?: { owner: string; sessionId: string; email?: string };
  requestedScopes?: string[];
  codeVerifier?: string;
  oauthTokenSecret?: string;
}

interface StoredOAuthRequestSession {
  signupDeclaration?: string;
  state: string;
  redirectUrl?: string;
  createdAt: string;
  provider?: 'google' | 'facebook' | 'x' | 'microsoft' | 'apple';
  oauthRedirectUri?: string;
  mailbox?: { owner: string; sessionId: string; email?: string };
  requestedScopes?: string[];
  codeVerifier?: string;
  oauthTokenSecret?: string;
}

interface LegacyAuthenticatedUserSession {
  user: any;
  accessToken?: string;
  refreshToken?: string;
  sessionId: string;
  createdAt: Date;
  expiresAt: Date;
  lastActivity: Date;
}

type AssociatedCompanyInfo = {
  companyId: string;
  companyName?: string;
  organizationId?: string;
};

type SpoofState = {
  actorEmail: string;
  targetEmail: string;
  activatedAt: string;
  spoofToken: string;
  expiresAt?: string;
};

const BUILTIN_COMPANY_DOMAIN = 'aglit.ai';
const BUILTIN_COMPANY_NAME = 'Aglit AI, Inc.';

const ENV_LINE_PATTERN = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/;

const parseSimpleEnvFile = (filePath: string): Record<string, string> => {
  const values: Record<string, string> = {};
  let content = '';
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return values;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const match = rawLine.match(ENV_LINE_PATTERN);
    if (!match) {
      continue;
    }
    const [, key, rawValue] = match;
    let value = rawValue.trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }

  return values;
};

const findMonorepoRoot = (startDir: string): string | null => {
  let currentDir = path.resolve(startDir);
  while (currentDir !== path.dirname(currentDir)) {
    const packageJsonPath = path.join(currentDir, 'package.json');
    if (fs.existsSync(packageJsonPath)) {
      try {
        const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
        if (packageJson?.name === 'aglit-ai-monorepo') {
          return currentDir;
        }
      } catch {
        // ignore and continue walking upward
      }
    }
    currentDir = path.dirname(currentDir);
  }
  return null;
};

// The hosted callback is registered once; state routes its result back to the
// original runtime. Only that runtime holds and validates the nonce/attempt.
const buildDesktopOAuthState = (provider: 'google' | 'facebook'): string =>
  createDesktopOAuthState(provider,
    process.env.AGLIT_RUNTIME_SUPERVISOR_MAIN_PORT || process.env.SERVER_PORT || '49117',
    randomBytes(32).toString('base64url'));

const deriveBuiltinCompanyAssociation = (email: string): AssociatedCompanyInfo | null => {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalized.endsWith(`@${BUILTIN_COMPANY_DOMAIN}`)) {
    return null;
  }
  return {
    companyId: BUILTIN_COMPANY_DOMAIN,
    companyName: BUILTIN_COMPANY_NAME,
  };
};

@injectable()
export class UserOAuthRouter {
  private static googleOAuthEnvFallbackCache: Record<string, string> | null = null;

  private static getGoogleOAuthEnvFallback(): Record<string, string> {
    if (this.googleOAuthEnvFallbackCache) {
      return this.googleOAuthEnvFallbackCache;
    }

    const isDev = process.env.NODE_ENV !== 'production';
    if (!isDev) {
      this.googleOAuthEnvFallbackCache = {};
      return this.googleOAuthEnvFallbackCache;
    }

    const repoRoot =
      findMonorepoRoot(process.cwd()) ?? findMonorepoRoot(__dirname) ?? process.cwd();
    const envValues: Record<string, string> = {};
    const candidateFiles = [
      path.join(repoRoot, '.env.shared'),
      path.join(repoRoot, '.env.development'),
      path.join(repoRoot, 'packages', 'desktop-app', '.env.development'),
    ];

    for (const filePath of candidateFiles) {
      if (!fs.existsSync(filePath)) {
        continue;
      }
      Object.assign(envValues, parseSimpleEnvFile(filePath));
    }

    this.googleOAuthEnvFallbackCache = envValues;
    return envValues;
  }

  /** Google registers the hosted callback once; the existing console relay
   * returns the code/state to the originating runtime's loopback callback. */
  public static get DEFAULT_REDIRECT_URI(): string {
    return process.env.AGLIT_GOOGLE_OAUTH_REDIRECT_URI || `${getAppBaseUrl()}/oauth/callback`;
  }

  public static get FACEBOOK_REDIRECT_URI(): string {
    return FACEBOOK_OAUTH_REDIRECT_URI;
  }

  public static get X_REDIRECT_URI(): string {
    const port = process.env.SERVER_PORT || '49117';
    return `http://localhost:${port}/oauth/x/callback`;
  }

  public static get MICROSOFT_REDIRECT_URI(): string {
    const configured =
      process.env.AGLIT_MICROSOFT_LOGIN_REDIRECT_URI || process.env.AGLIT_MICROSOFT_REDIRECT_URI;
    if (typeof configured === 'string' && configured.trim().length > 0) {
      return configured.trim();
    }
    const port = process.env.SERVER_PORT || '49117';
    return `http://localhost:${port}/oauth/microsoft/callback`;
  }

  // Resolve Google OAuth credentials lazily because the Electron main process
  // loads env files after modules are imported in dev.
  private static getGoogleClientId(): string {
    const envFallback = this.getGoogleOAuthEnvFallback();
    return (
      process.env.GOOGLE_WEB_CLIENT_ID ||
      process.env.GOOGLE_CLIENT_ID ||
      envFallback.GOOGLE_WEB_CLIENT_ID ||
      envFallback.GOOGLE_CLIENT_ID ||
      '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com'
    );
  }

  private static getGoogleLoginClientId(): string {
    const envFallback = this.getGoogleOAuthEnvFallback();
    return (
      process.env.GOOGLE_LOGIN_CLIENT_ID ||
      envFallback.GOOGLE_LOGIN_CLIENT_ID ||
      this.getGoogleClientId()
    );
  }

  private static getGoogleGmailSendClientId(): string {
    const envFallback = this.getGoogleOAuthEnvFallback();
    return (
      process.env.GOOGLE_GMAIL_SEND_CLIENT_ID ||
      envFallback.GOOGLE_GMAIL_SEND_CLIENT_ID ||
      this.getGoogleClientId()
    );
  }

  private static resolveGoogleOAuthClientConfig(scopes: string[]): {
    clientId: string;
    credentialSource: GoogleOAuthCredentialSource;
    includeGrantedScopes: boolean;
  } {
    const normalizedScopes = normalizeScopeList(scopes, GOOGLE_LOGIN_SCOPES);
    const isLoginOnlyScopeSet = scopesMatchExactly(normalizedScopes, GOOGLE_LOGIN_SCOPES);
    const isGmailCredentialScopeSet =
      scopesMatchExactly(normalizedScopes, GOOGLE_MONITORED_MAILBOX_SCOPES) ||
      scopesMatchExactly(normalizedScopes, GOOGLE_MONITORED_MAILBOX_WITH_LOGIN_SCOPES) ||
      scopesMatchExactly(normalizedScopes, GOOGLE_GMAIL_SEND_ONLY_SCOPES) ||
      scopesMatchExactly(normalizedScopes, GOOGLE_GMAIL_SEND_WITH_LOGIN_SCOPES);
    const isFullWorkspaceScopeSet = scopesMatchExactly(normalizedScopes, GOOGLE_WORKSPACE_SCOPES);

    if (isLoginOnlyScopeSet) {
      return {
        clientId: this.getGoogleLoginClientId(),
        credentialSource: 'login_explicit',
        includeGrantedScopes: false,
      };
    }

    if (isGmailCredentialScopeSet) {
      return {
        clientId: this.getGoogleGmailSendClientId(),
        credentialSource: 'gmail_send',
        includeGrantedScopes: false,
      };
    }

    return {
      clientId: this.getGoogleClientId(),
      credentialSource: 'workspace_full_access',
      includeGrantedScopes: isFullWorkspaceScopeSet,
    };
  }
  private static readonly FACEBOOK_APP_ID =
    process.env.AGLIT_FACEBOOK_LOGIN_APP_ID ||
    process.env.FACEBOOK_LOGIN_APP_ID ||
    process.env.AGLIT_FACEBOOK_APP_ID ||
    process.env.FACEBOOK_APP_ID ||
    process.env.META_APP_ID ||
    '1457037565868722';
  private static readonly MICROSOFT_CLIENT_ID =
    process.env.AGLIT_MICROSOFT_LOGIN_CLIENT_ID ||
    process.env.AGLIT_MICROSOFT_CLIENT_ID ||
    process.env.MICROSOFT_CLIENT_ID ||
    process.env.AZURE_CLIENT_ID ||
    process.env.AZURE_AD_CLIENT_ID ||
    '';
  private static readonly MICROSOFT_TENANT_ID =
    process.env.AGLIT_MICROSOFT_TENANT_ID ||
    process.env.MICROSOFT_TENANT_ID ||
    process.env.AZURE_TENANT_ID ||
    process.env.AZURE_AD_TENANT_ID ||
    'common';
  private static sessions = new Map<string, OAuthRequestSession>(); // Static to persist across instances
  private unifiedStorage: UnifiedOAuthStorage | null = null; // Unified OAuth storage
  private static readonly REQUEST_SESSION_STORAGE_KEY = 'requestSessions';
  private static readonly SPOOF_STORAGE_KEY = 'spoofState';

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    // Load unified OAuth storage on startup
    this.loadUnifiedStorage();

    // Disable automatic periodic cleanup - only cleanup when refresh tokens are confirmed invalid
    // setInterval(() => this.cleanupExpiredSessions(), 2 * 60 * 60 * 1000);
  }

  private async requestAuthenticatedPublicApi(
    route: string,
    input: unknown,
    options?: {
      timeoutMs?: number;
      authRequiredMessage?: string;
    }
  ): Promise<
    { ok: true; status: number; payload: any } | { ok: false; status: number; payload: any }
  > {
    const session = await this.getCurrentActiveSession();
    if (!session?.tokens?.accessToken) {
      return {
        ok: false,
        status: 401,
        payload: {
          error: options?.authRequiredMessage ?? 'Authentication required',
        },
      };
    }

    const publicApiClient = createDesktopPublicApiClient() as unknown as {
      request: (
        path: string,
        input: unknown,
        requestOptions?: unknown
      ) => Promise<globalThis.Response>;
    };
    const publicApiHeaders = await this.buildPublicApiAuthHeaders(session);
    const response = await publicApiClient.request(route, input, {
      headers: publicApiHeaders,
      signal: AbortSignal.timeout(options?.timeoutMs ?? 10000),
    });

    const text = await response.text();
    const payload = text.length > 0 ? JSON.parse(text) : {};
    return response.ok
      ? { ok: true, status: response.status, payload }
      : { ok: false, status: response.status, payload };
  }





  /**
   * Generate Google OAuth authorization URL.
   * Created lazily to ensure SERVER_PORT is set correctly (especially in bundled apps).
   */
  private buildGoogleOAuthUrl(
    state: string,
    scopes: string[] = GOOGLE_LOGIN_SCOPES,
    preferredEmail = ''
  ): string {
    const redirectUri = UserOAuthRouter.DEFAULT_REDIRECT_URI;
    const normalizedScopes = normalizeScopeList(scopes, GOOGLE_LOGIN_SCOPES);
    const googleClientConfig = UserOAuthRouter.resolveGoogleOAuthClientConfig(normalizedScopes);

    const params = new URLSearchParams({
      client_id: googleClientConfig.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: normalizedScopes.join(' '),
      state,
      access_type: 'offline',
      prompt: preferredEmail ? 'consent' : 'select_account consent',
      include_granted_scopes: googleClientConfig.includeGrantedScopes ? 'true' : 'false',
    });

    if (preferredEmail) params.set('login_hint', preferredEmail);

    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  private buildFacebookOAuthUrl(state: string): string {
    if (!UserOAuthRouter.FACEBOOK_APP_ID) {
      throw new Error(
        'Facebook OAuth login is not configured. Missing AGLIT_FACEBOOK_LOGIN_APP_ID.'
      );
    }

    const params = new URLSearchParams({
      client_id: UserOAuthRouter.FACEBOOK_APP_ID,
      redirect_uri: UserOAuthRouter.FACEBOOK_REDIRECT_URI,
      response_type: 'code',
      scope: FACEBOOK_LOGIN_SCOPES.join(','),
      state,
    });

    return `https://www.facebook.com/v22.0/dialog/oauth?${params.toString()}`;
  }

  private buildMicrosoftOAuthUrl(
    state: string,
    options?: {
      clientId?: string;
      tenantId?: string;
      codeChallenge?: string;
    }
  ): string {
    const clientId = options?.clientId?.trim() || UserOAuthRouter.MICROSOFT_CLIENT_ID;
    if (!clientId) {
      throw new Error(
        'Microsoft OAuth login is not configured. Missing AGLIT_MICROSOFT_LOGIN_CLIENT_ID or AGLIT_MICROSOFT_CLIENT_ID.'
      );
    }
    const tenantId = options?.tenantId?.trim() || UserOAuthRouter.MICROSOFT_TENANT_ID;
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      response_mode: 'query',
      redirect_uri: UserOAuthRouter.MICROSOFT_REDIRECT_URI,
      scope: MICROSOFT_LOGIN_SCOPES.join(' '),
      state,
    });
    if (options?.codeChallenge) {
      params.set('code_challenge', options.codeChallenge);
      params.set('code_challenge_method', 'S256');
    }
    return `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/authorize?${params.toString()}`;
  }

  private resolveRequestedGoogleScopes(
    rawScopes: unknown,
    fallbackScopes: string[] = GOOGLE_LOGIN_SCOPES
  ): string[] {
    const parts = Array.isArray(rawScopes)
      ? rawScopes.flatMap(value =>
          typeof value === 'string' ? value.split(/[,\s]+/).map(entry => entry.trim()) : []
        )
      : typeof rawScopes === 'string'
        ? rawScopes.split(/[,\s]+/).map(value => value.trim())
        : [];

    if (parts.length === 0) {
      return fallbackScopes;
    }

    const resolved = parts
      .map(value => {
        const mapped = GOOGLE_SCOPE_ALIAS_MAP.get(value);
        if (mapped) return mapped;
        // Allow explicit Google OAuth scope URLs passed by workspace tools.
        if (value === 'openid' || value.startsWith('https://www.googleapis.com/auth/')) {
          return value;
        }
        return '';
      })
      .filter((value): value is string => typeof value === 'string' && value.length > 0);

    return normalizeScopeList(resolved, fallbackScopes);
  }

  private withGoogleIdentityScopesForOAuth(scopes: string[]): string[] {
    const normalized = normalizeScopeList(scopes, GOOGLE_LOGIN_SCOPES);
    if (!hasAllScopes(normalized, GOOGLE_LOGIN_SCOPES)) {
      return normalizeScopeList([...GOOGLE_LOGIN_SCOPES, ...normalized], GOOGLE_LOGIN_SCOPES);
    }

    return normalized;
  }

  private getMostRecentGoogleSession(
    storage: UnifiedOAuthStorage,
    requiredScopes: string[] = [],
    preferredEmail?: string | null
  ): UserOAuthSession | null {
    const normalizedRequiredScopes = normalizeScopeList(requiredScopes);
    const requiredScopeKey = getRequiredGoogleScopeKey(normalizedRequiredScopes);
    const normalizedPreferredEmail = normalizeGoogleSessionEmail(preferredEmail);
    const activeGoogleEmails = new Set(
      Object.values(storage.userSessions)
        .filter(
          session =>
            session.session.isActive &&
            normalizePublicApiRefreshProvider(session.user.provider) === 'google'
        )
        .map(session => normalizeGoogleSessionEmail(session.user.email))
        .filter(Boolean)
    );
    return (
      Object.values(storage.userSessions)
        .filter(
          session =>
            normalizePublicApiRefreshProvider(session.user.provider) === 'google' &&
            !session.tokens.accessToken.startsWith('aglit-session-v1.') &&
            (session.session.isActive ||
              (activeGoogleEmails.has(normalizeGoogleSessionEmail(session.user.email)) &&
                Boolean(session.tokens.refreshToken))) &&
            (normalizedRequiredScopes.length === 0 ||
              hasAllScopes(session.tokens.scopes, normalizedRequiredScopes))
        )
        .sort((a, b) => {
          const leftEmail = normalizeGoogleSessionEmail(a.user.email);
          const rightEmail = normalizeGoogleSessionEmail(b.user.email);
          const leftEmailMatch =
            normalizedPreferredEmail.length > 0 && leftEmail === normalizedPreferredEmail;
          const rightEmailMatch =
            normalizedPreferredEmail.length > 0 && rightEmail === normalizedPreferredEmail;
          if (leftEmailMatch !== rightEmailMatch) {
            return leftEmailMatch ? -1 : 1;
          }
          if (a.session.isActive !== b.session.isActive) {
            return a.session.isActive ? -1 : 1;
          }
          const leftExact =
            (a.tokens.scopeKey ?? buildGoogleScopeKey(a.tokens.scopes ?? [])) === requiredScopeKey;
          const rightExact =
            (b.tokens.scopeKey ?? buildGoogleScopeKey(b.tokens.scopes ?? [])) === requiredScopeKey;
          if (leftExact !== rightExact) {
            return leftExact ? -1 : 1;
          }
          return (
            new Date(b.session.lastActivity).getTime() - new Date(a.session.lastActivity).getTime()
          );
        })[0] || null
    );
  }

  // Browser success must mean the same session is visible to Desktop status.
  // Start from disk because another router or a background renewal may have written since startup.
  private async saveBrowserSignIn(session: UserOAuthSession): Promise<void> {
    const key = OAuthStorageHelper.STORAGE_KEY;
    try {
      const stored = await this.storageManager.get<UnifiedOAuthStorage>(key, 'sessions');
      const next = OAuthStorageHelper.addSession(stored ?? OAuthStorageHelper.createEmptyStorage(), session);
      await this.storageManager.put(key, 'sessions', next);
      if (process.argv.includes('--computer-use')) {
        const current = await currentApplicationAuthorization(this.storageManager);
        if (current?.session.sessionId !== session.sessionId || !current.session.user.email) {
          throw new Error('Sign-in unavailable to Desktop');
        }
      }
      this.unifiedStorage = next;
    } catch {
      // Never let a stale in-memory login mask a failed write or readback.
      this.unifiedStorage = null;
      throw new Error('Desktop could not confirm local sign-in. Retry setup on this computer.');
    }
  }

  private createGoogleUserSession(params: {
    user: {
      id: string;
      userId?: string;
      email: string;
      firstName?: string;
      lastName?: string;
    };
    accessToken: string;
    refreshToken?: string;
    expiresIn?: number;
    scopes?: unknown;
    requestedScopes?: string[];
    publicApiSession?: {
      expiresAt?: string;
      sessionId?: string;
      csrfToken?: string;
    };
  }): UserOAuthSession {
    const sessionId = randomBytes(32).toString('base64url');
    const now = new Date();
    const sessionExpiry = new Date(params.publicApiSession?.expiresAt ?? now.getTime() + 24 * 60 * 60 * 1000);
    const tokenExpiresIn =
      typeof params.expiresIn === 'number' && params.expiresIn > 0 ? params.expiresIn : 3600;
    const tokenExpiry = new Date(now.getTime() + tokenExpiresIn * 1000);
    const normalizedScopes = normalizeScopeList(
      params.scopes,
      params.requestedScopes ?? GOOGLE_LOGIN_SCOPES
    );
    const scopeKey = buildGoogleScopeKey(normalizedScopes);

    return {
      sessionId,
      user: {
        id: params.user.id,
        userId: params.user.userId || params.user.id,
        email: params.user.email,
        firstName: params.user.firstName || '',
        lastName: params.user.lastName || '',
        provider: 'google',
        providerId: params.user.id,
      },
      tokens: {
        accessToken: params.accessToken,
        refreshToken: params.refreshToken,
        tokenType: 'Bearer',
        expiresAt: tokenExpiry.toISOString(),
        scopes: normalizedScopes,
        scopeKey,
      },
      publicApiSession:
        typeof params.publicApiSession?.sessionId === 'string' &&
        params.publicApiSession.sessionId.trim().length > 0
          ? {
              sessionId: params.publicApiSession.sessionId,
              csrfToken:
                typeof params.publicApiSession.csrfToken === 'string' &&
                params.publicApiSession.csrfToken.trim().length > 0
                  ? params.publicApiSession.csrfToken
                  : undefined,
            }
          : undefined,
      session: {
        createdAt: now.toISOString(),
        lastActivity: now.toISOString(),
        expiresAt: sessionExpiry.toISOString(),
        isActive: true,
      },
    };
  }

  /**
   * Load unified OAuth storage from disk
   */
  private async loadUnifiedStorage() {
    try {
      // Try to load unified storage first
      let storage = await this.storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!storage) {
        storage = OAuthStorageHelper.createEmptyStorage();
      }

      // Skip automatic cleanup on startup - only cleanup when refresh tokens fail
      this.unifiedStorage = storage;
    } catch {
      // A read failure is not evidence that the account store is empty.
      this.unifiedStorage = null;
    }
  }

  /**
   * Persist unified OAuth storage to disk
   */
  private async persistUnifiedStorage() {
    if (!this.unifiedStorage) return;

    try {
      // Static refresh paths write storage directly. Never roll a renewed account session
      // back to this instance's older cached copy.
      const stored = await this.storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );
      for (const [id, cached] of Object.entries(this.unifiedStorage.userSessions ?? {})) {
        const latest = stored?.userSessions?.[id];
        if (latest?.publicApiSession && cached.publicApiSession &&
            Date.parse(latest.session.expiresAt) > Date.parse(cached.session.expiresAt)) {
          cached.publicApiSession = latest.publicApiSession;
          cached.session = { ...cached.session, expiresAt: latest.session.expiresAt };
        }
      }
      await this.storageManager.put(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions',
        this.unifiedStorage
      );
    } catch {
      // Failed to persist storage
    }
  }

  private async loadRequestSessionsFromStorage(): Promise<
    Record<string, StoredOAuthRequestSession>
  > {
    const stored = await this.storageManager.get<Record<string, StoredOAuthRequestSession>>(
      OAuthStorageHelper.STORAGE_KEY,
      UserOAuthRouter.REQUEST_SESSION_STORAGE_KEY
    );
    return stored ?? {};
  }

  private async saveRequestSessionsToStorage(
    sessions: Record<string, StoredOAuthRequestSession>
  ): Promise<void> {
    try {
      await this.storageManager.put(
        OAuthStorageHelper.STORAGE_KEY,
        UserOAuthRouter.REQUEST_SESSION_STORAGE_KEY,
        sessions
      );
    } catch {
      // Failed to persist request sessions
    }
  }

  private async storeOAuthRequestSession(session: OAuthRequestSession): Promise<void> {
    UserOAuthRouter.sessions.set(session.state, session);
    const stored = await this.loadRequestSessionsFromStorage();
    stored[session.state] = {
      state: session.state,
      redirectUrl: session.redirectUrl,
      createdAt: session.createdAt.toISOString(),
      provider: session.provider,
      requestedScopes: session.requestedScopes,
      codeVerifier: session.codeVerifier,
      oauthTokenSecret: session.oauthTokenSecret,
      signupDeclaration: session.signupDeclaration,
      oauthRedirectUri: session.oauthRedirectUri,
      mailbox: session.mailbox,
    };
    await this.saveRequestSessionsToStorage(stored);
  }

  private async getOAuthRequestSession(state: string): Promise<OAuthRequestSession | null> {
    const existing = UserOAuthRouter.sessions.get(state);
    if (existing) {
      const age = Date.now() - existing.createdAt.getTime();
      if (!Number.isFinite(age) || age < 0 || age > 15 * 60_000) {
        await this.removeOAuthRequestSession(state);
        return null;
      }
      return existing;
    }

    const stored = await this.loadRequestSessionsFromStorage();
    const entry = stored[state];
    if (!entry) {
      return null;
    }

    const session: OAuthRequestSession = {
      state: entry.state,
      redirectUrl: entry.redirectUrl,
      createdAt: new Date(entry.createdAt),
      provider: entry.provider,
      requestedScopes: entry.requestedScopes,
      codeVerifier: entry.codeVerifier,
      oauthTokenSecret: entry.oauthTokenSecret,
      signupDeclaration: entry.signupDeclaration,
      oauthRedirectUri: entry.oauthRedirectUri,
      mailbox: entry.mailbox,
    };
    const age = Date.now() - session.createdAt.getTime();
    if (!Number.isFinite(age) || age < 0 || age > 15 * 60_000) {
      await this.removeOAuthRequestSession(state);
      return null;
    }
    UserOAuthRouter.sessions.set(state, session);
    return session;
  }

  private async removeOAuthRequestSession(state: string): Promise<void> {
    UserOAuthRouter.sessions.delete(state);
    const stored = await this.loadRequestSessionsFromStorage();
    if (stored[state]) {
      delete stored[state];
      await this.saveRequestSessionsToStorage(stored);
    }
  }

  private async pruneOAuthRequestSessions(maxAgeMs: number): Promise<void> {
    const cutoff = Date.now() - maxAgeMs;
    let storedDirty = false;

    for (const [key, session] of UserOAuthRouter.sessions.entries()) {
      if (session.createdAt.getTime() < cutoff) {
        UserOAuthRouter.sessions.delete(key);
      }
    }

    const stored = await this.loadRequestSessionsFromStorage();
    for (const [key, entry] of Object.entries(stored)) {
      const createdAt = Date.parse(entry.createdAt);
      if (!Number.isFinite(createdAt) || createdAt < cutoff) {
        delete stored[key];
        storedDirty = true;
      }
    }

    if (storedDirty) {
      await this.saveRequestSessionsToStorage(stored);
    }
  }

  private isAglitEmployeeEmail(email: string | null | undefined): boolean {
    return isInternalAdminEmail(email);
  }

  private async getSpoofState(actorEmail?: string): Promise<SpoofState | null> {
    const stored = await this.storageManager.get<SpoofState>(
      OAuthStorageHelper.STORAGE_KEY,
      UserOAuthRouter.SPOOF_STORAGE_KEY
    );
    if (
      !stored ||
      typeof stored.targetEmail !== 'string' ||
      typeof stored.actorEmail !== 'string' ||
      typeof stored.spoofToken !== 'string'
    ) {
      if (stored) {
        await this.setSpoofState(null);
      }
      return null;
    }
    const storedActorEmail = stored.actorEmail.trim().toLowerCase();
    const targetEmail = stored.targetEmail.trim().toLowerCase();
    const spoofToken = stored.spoofToken.trim();
    if (!storedActorEmail || !targetEmail || !spoofToken) {
      await this.setSpoofState(null);
      return null;
    }
    const expectedActorEmail = actorEmail?.trim().toLowerCase();
    if (expectedActorEmail && storedActorEmail !== expectedActorEmail) {
      await this.setSpoofState(null);
      return null;
    }
    return {
      actorEmail: storedActorEmail,
      targetEmail,
      spoofToken,
      activatedAt:
        typeof stored.activatedAt === 'string' && stored.activatedAt.trim().length > 0
          ? stored.activatedAt
          : new Date().toISOString(),
      expiresAt:
        typeof stored.expiresAt === 'string' && stored.expiresAt.trim().length > 0
          ? stored.expiresAt
          : undefined,
    };
  }

  private async setSpoofState(state: SpoofState | null): Promise<void> {
    if (!state) {
      await this.storageManager.delete(
        OAuthStorageHelper.STORAGE_KEY,
        UserOAuthRouter.SPOOF_STORAGE_KEY
      );
      return;
    }
    await this.storageManager.put(
      OAuthStorageHelper.STORAGE_KEY,
      UserOAuthRouter.SPOOF_STORAGE_KEY,
      {
        actorEmail: state.actorEmail.trim().toLowerCase(),
        targetEmail: state.targetEmail.trim().toLowerCase(),
        spoofToken: state.spoofToken.trim(),
        activatedAt: state.activatedAt,
        expiresAt: state.expiresAt,
      } satisfies SpoofState
    );
  }

  private async getEffectiveSpoofState(session: UserOAuthSession): Promise<SpoofState | null> {
    if (!this.isAglitEmployeeEmail(session.user.email)) {
      await this.setSpoofState(null);
      return null;
    }
    return await this.getSpoofState(session.user.email);
  }

  private async buildPublicApiAuthHeaders(
    session: UserOAuthSession,
    options?: { useActorToken?: boolean }
  ): Promise<HeadersInit | undefined> {
    if (!options?.useActorToken) {
      const spoof = await this.getEffectiveSpoofState(session);
      if (spoof?.spoofToken) {
        return createBearerAuthHeaders(spoof.spoofToken);
      }
    }
    if(session.publicApiSession?.origin&&session.publicApiSession.origin!==new URL(getAppBaseUrl()).origin)throw Error('Account server mismatch');
    if(session.tokens.accessToken.startsWith('aglit-session-v1.'))return createBearerAuthHeaders(session.tokens.accessToken);
    const publicApiSessionId = session.publicApiSession?.sessionId?.trim();
    if (publicApiSessionId) {
      const headers: Record<string, string> = {
        Cookie: `aglit_session_id=${encodeURIComponent(publicApiSessionId)}`,
      };
      const csrfToken = session.publicApiSession?.csrfToken?.trim();
      if (csrfToken) {
        headers['X-AGLIT-CSRF'] = csrfToken;
      }
      return headers;
    }
    return createBearerAuthHeaders(session.tokens.accessToken);
  }

  /**
   * Check if session needs refresh (within 5 minutes of expiry)
   */
  private async refreshSessionIfNeeded(session: UserOAuthSession): Promise<UserOAuthSession> {
    const now = new Date();

    const fiveMinutesFromNow = new Date(now.getTime() + 5 * 60 * 1000);
    const tokenExpiry = new Date(session.tokens.expiresAt);

    // The Public API cookie authenticates app routes, but notification and provider integrations
    // may still consume this OAuth access token. Refresh it independently instead of treating the
    // presence of a Public API session as proof that the access token is current.
    // If session expires within 5 minutes, try to refresh
    if (tokenExpiry <= fiveMinutesFromNow && session.tokens.refreshToken) {
      try {
        // Use Cloudflare Worker public API to refresh token (has client secrets)
        // Add timeout to prevent hanging when management API is unavailable
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000); // 10 second timeout

        const refreshToken = session.tokens.refreshToken;
        if (!refreshToken) {
          return session;
        }

        const refreshResponse = await createDesktopPublicApiClient().request(
          '/users/refresh-token',
          {
            refreshToken,
            userEmail: session.user.email,
            provider: normalizePublicApiRefreshProvider(session.user.provider),
            ...(normalizePublicApiRefreshProvider(session.user.provider) === 'google'
              ? { oauthClientId: UserOAuthRouter.resolveGoogleOAuthClientConfig(session.tokens.scopes ?? GOOGLE_LOGIN_SCOPES).clientId,
                  oauthCredentialSource: UserOAuthRouter.resolveGoogleOAuthClientConfig(session.tokens.scopes ?? GOOGLE_LOGIN_SCOPES).credentialSource }
              : {}),
          },
          {
            signal: controller.signal,
            headers: accountSessionRefreshHeaders(session),
          }
        );

        clearTimeout(timeoutId);

        if (refreshResponse.ok) {
          const tokenData = (await refreshResponse.json()) as PublicRefreshResponse;

          // Validate the response contains required fields
          if (typeof tokenData.accessToken !== 'string' || !tokenData.accessToken.trim()) {
            throw new Error('Invalid refresh response: missing access token');
          }

          // Update session with new token and extended expiry
          // Also migrate userId if the refresh response includes user info
          const updatedSession: UserOAuthSession = {
            ...session,
            user: {
              ...session.user,
              // Migrate userId from refresh response if available and not already set
              ...(tokenData.user?.userId && !session.user.userId
                ? { userId: tokenData.user.userId }
                : {}),
            },
            tokens: {
              ...session.tokens,
              accessToken: tokenData.accessToken,
              refreshToken: tokenData.refreshToken || session.tokens.refreshToken,
              expiresAt: new Date(Date.now() + (tokenData.expiresIn || 3600) * 1000).toISOString(),
              scopes: normalizeScopeList(tokenData.scopes, session.tokens.scopes),
              scopeKey: buildGoogleScopeKey(
                normalizeScopeList(tokenData.scopes, session.tokens.scopes)
              ),
            },
            session: {
              ...session.session,
              lastActivity: now.toISOString(),
            },
          };
          Object.assign(updatedSession, applyAccountSessionRenewal(updatedSession, tokenData));

          // Update in unified storage
          if (this.unifiedStorage) {
            this.unifiedStorage = OAuthStorageHelper.addSession(
              this.unifiedStorage,
              updatedSession
            );
            await this.persistUnifiedStorage();
          }

          return updatedSession;
        } else {
          let responseBody = '';
          try {
            responseBody = await refreshResponse.text();
          } catch {
            responseBody = '';
          }

          if (isPermanentRefreshAuthFailure(refreshResponse.status, responseBody)) {
            const retiredSession = sessionAfterPermanentRefreshFailure(session, responseBody);
            if (this.unifiedStorage) {
              this.unifiedStorage = OAuthStorageHelper.addSession(
                this.unifiedStorage,
                retiredSession
              );
              await this.persistUnifiedStorage();
            }
            console.warn('⚠️ [UserOAuth] Refresh token is invalid', {
              status: refreshResponse.status,
              hasBody: responseBody.length > 0,
              accountSessionActive: retiredSession.session.isActive,
            });
            return retiredSession;
          }

          // Keep local session data on transient refresh failures. We have seen backend/provider
          // outages fail refresh without invalidating the user's local session.
          console.warn('⚠️ [UserOAuth] Access token refresh failed; preserving local session', {
            status: refreshResponse.status,
            hasBody: responseBody.length > 0,
          });
        }
      } catch {
        // Don't mark session as inactive on network errors - these are temporary
      }
    }

    // Update last activity regardless
    const updatedSession: UserOAuthSession = {
      ...session,
      session: {
        ...session.session,
        lastActivity: now.toISOString(),
      },
    };

    if (this.unifiedStorage) {
      this.unifiedStorage = OAuthStorageHelper.addSession(this.unifiedStorage, updatedSession);
    }

    return updatedSession;
  }

  /**
   * Get Google OAuth authorization URL (local generation, secure exchange via public API)
   */
  private async getGoogleAuthUrl(req: Request, res: Response) {
    try {
      const state = buildDesktopOAuthState('google');
      const redirectUrl = req.query.redirect as string;
      const requestedScopes = this.withGoogleIdentityScopesForOAuth(
        this.resolveRequestedGoogleScopes(req.query.scopes, GOOGLE_LOGIN_SCOPES)
      );

      // Store session for callback validation
      const session: OAuthRequestSession = {
        state,
        redirectUrl,
        signupDeclaration: req.query.signupDeclaration === 'age-and-terms-2026-12-14' ? 'age-and-terms-2026-12-14' : undefined,
        createdAt: new Date(),
        requestedScopes,
        provider: 'google',
        oauthRedirectUri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
      };
      if (UserOAuthRouter.resolveGoogleOAuthClientConfig(requestedScopes).credentialSource === 'gmail_send') {
        const owner = await UserOAuthRouter.mailboxOwner(this.storageManager);
        if (!owner) return res.status(401).json({ error: 'Sign in to Aglit before connecting Gmail.' });
        session.mailbox = { owner: owner.key, sessionId: owner.sessionId,
          email: typeof req.query.email === 'string' ? normalizeGoogleSessionEmail(req.query.email) || undefined : undefined };
      }
      await this.storeOAuthRequestSession(session);

      // Clean up old sessions (> 2 hours in development, 1 hour in production)
      const maxAgeMs = process.env.NODE_ENV === 'development' ? 2 * 60 * 60 * 1000 : 60 * 60 * 1000;
      await this.pruneOAuthRequestSessions(maxAgeMs);

      // Generate OAuth URL locally (only needs client ID, not secret)
      const preferredEmail =
        typeof req.query.email === 'string' ? normalizeGoogleSessionEmail(req.query.email) : '';
      const authUrl = this.buildGoogleOAuthUrl(state, requestedScopes, preferredEmail);

      res.json({ authUrl, scopes: requestedScopes });
    } catch (error) {
      console.error('Failed to generate auth URL:', error);
      res.status(500).json({ error: 'Failed to generate authorization URL' });
    }
  }

  // Mailbox credentials are not login sessions. Keep them out of userSessions
  // and select them only for Gmail operations by the same account and server.
  private static async mailboxOwner(storage: FileStorageManager) {
    const app = await currentApplicationAuthorization(storage);
    if (!app || !app.session.user.id) return null;
    const key = createHash('sha256').update(JSON.stringify([app.origin, app.session.user.id])).digest('hex');
    return { key: 'gmail-' + key, sessionId: app.session.sessionId, token: app.token };
  }

  private static async exchangeMailbox(
    storage: FileStorageManager,
    owner: MailboxOwner,
    input: PublicApiRouteInput<'/users/me/oauth/google/mailbox'>,
    required: string[],
    previous?: MailboxGrant
  ): Promise<MailboxGrant> {
    const response = await createDesktopPublicApiClient().request('/users/me/oauth/google/mailbox', input, {
      headers: createBearerAuthHeaders(owner.token), signal: createAbortTimeoutSignal(20_000),
    });
    if (!response.ok) throw Error('Gmail authorization failed (' + response.status + ')');
    const data = await response.json() as PublicApiRouteOutput<'/users/me/oauth/google/mailbox'>;
    const email = normalizeGoogleSessionEmail(data.email);
    if (!email || !data.accessToken || !(data.expiresIn > 0) ||
        (input.email && email !== normalizeGoogleSessionEmail(input.email)) ||
        !hasAllScopes(data.scopes, required)) throw Error('Invalid Gmail authorization');
    const current = await UserOAuthRouter.mailboxOwner(storage);
    if (current?.key !== owner.key || current.sessionId !== owner.sessionId) throw Error('Account changed');
    const grants = await storage.get<MailboxGrant[]>(OAuthStorageHelper.STORAGE_KEY, owner.key) ?? [];
    const grant: MailboxGrant = {
      email, accessToken: data.accessToken, refreshToken: data.refreshToken ?? previous?.refreshToken,
      expiresAt: Date.now() + data.expiresIn * 1000, scopes: normalizeScopeList(data.scopes),
      sessionId: previous?.sessionId ?? randomBytes(32).toString('base64url'),
    };
    await storage.put(OAuthStorageHelper.STORAGE_KEY, owner.key, [grant, ...grants.filter(g => g.email !== email)]);
    return grant;
  }

  private static async connectedMailboxes(storage: FileStorageManager, scopes: string[], email?: string) {
    if (!scopes.length || !scopes.every(scope => GOOGLE_MONITORED_MAILBOX_SCOPES.includes(scope))) return [];
    const owner = await UserOAuthRouter.mailboxOwner(storage);
    if (!owner) return [];
    const grants = await storage.get<MailboxGrant[]>(OAuthStorageHelper.STORAGE_KEY, owner.key) ?? [];
    const ready: MailboxGrant[] = [];
    for (const stored of grants) {
      if ((email && stored.email !== email) || !hasAllScopes(stored.scopes, scopes)) continue;
      let grant = stored;
      if (grant.expiresAt < Date.now() + 60_000 && grant.refreshToken) {
        try {
          grant = await UserOAuthRouter.exchangeMailbox(storage, owner, {
            oauthClientId: UserOAuthRouter.getGoogleGmailSendClientId(),
            refreshToken: grant.refreshToken, email: grant.email,
          }, scopes, grant);
        } catch { continue; }
      }
      if (grant.expiresAt > Date.now() && hasAllScopes(grant.scopes, scopes)) ready.push(grant);
    }
    return ready;
  }

  private async getGoogleMailboxStatus(req: Request, res: Response) {
    try {
      // The OAuth callback may persist through a different router instance.
      // Read its latest session instead of keeping a pre-connection snapshot.
      await this.loadUnifiedStorage();
      const requiredScopes = this.resolveRequestedGoogleScopes(
        req.query.scopes ?? GOOGLE_MONITORED_MAILBOX_SCOPES
      );
      const preferredEmail =
        typeof req.query.email === 'string' ? normalizeGoogleSessionEmail(req.query.email) : '';
      const [mailbox] = await UserOAuthRouter.connectedMailboxes(this.storageManager, requiredScopes, preferredEmail);
      if (mailbox) {
        const verified = await verifyGoogleTokenScopes(mailbox.accessToken);
        const grantedScopes = verified.ok ? verified.scopes : [];
        const missingScopes = requiredScopes.filter(scope => !hasAllScopes(grantedScopes, [scope]));
        return res.json({ provider: 'google', connected: true, ready: !missingScopes.length,
          email: mailbox.email, grantedScopes, requiredScopes, missingScopes });
      }
      const session = this.unifiedStorage
        ? this.getMostRecentGoogleSession(this.unifiedStorage, requiredScopes, preferredEmail)
        : null;

      if (!session || (preferredEmail && normalizeGoogleSessionEmail(session.user.email) !== preferredEmail)) {
        return res.json({
          provider: 'google',
          connected: false,
          ready: false,
          requiredScopes,
          grantedScopes: [],
          missingScopes: requiredScopes,
        });
      }

      let resolvedSession = session;
      try {
        resolvedSession = await this.refreshSessionIfNeeded(session);
      } catch (error) {
        console.warn('⚠️ [UserOAuth] Failed to refresh Google mailbox session for status', {
          error: error instanceof Error ? error.message : String(error),
        });
      }

      let grantedScopes = normalizeScopeList(resolvedSession.tokens.scopes);
      const verified = await verifyGoogleTokenScopes(resolvedSession.tokens.accessToken);
      if (verified.ok) {
        grantedScopes = normalizeScopeList(verified.scopes, grantedScopes);
      }

      const missingScopes = requiredScopes.filter(scope => !grantedScopes.includes(scope));

      return res.json({
        provider: 'google',
        connected: true,
        ready: missingScopes.length === 0,
        email: resolvedSession.user.email,
        grantedScopes,
        requiredScopes,
        missingScopes,
        lastActivity: resolvedSession.session.lastActivity,
      });
    } catch (error) {
      console.error('Failed to get Google mailbox status:', error);
      return res.status(500).json({ error: 'Failed to get Google mailbox status' });
    }
  }

  /**
   * Handle Google OAuth callback
   */
  private async getGoogleWorkspaceToken(req: Request, res: Response) {
    const remoteAddress = req.socket.remoteAddress || '';
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress)) {
      return res.status(403).json({ ok: false, reason: 'local_access_required' });
    }

    const requiredScopes = this.resolveRequestedGoogleScopes(req.query.scopes, []);
    const preferredEmail =
      typeof req.query.email === 'string' ? normalizeGoogleSessionEmail(req.query.email) : '';
    const resolved = await UserOAuthRouter.getGoogleAccessTokensForScopes(
      this.storageManager,
      requiredScopes
    );
    if (!resolved.ok) {
      return res.json({
        ok: false,
        reason: resolved.reason,
        message: resolved.message,
        tokenScopes: resolved.tokenScopes,
      });
    }

    const accounts = resolved.tokens.map(token => token.email).filter(Boolean);
    if (!preferredEmail && accounts.length > 1) {
      return res.json({
        ok: false,
        reason: 'google_account_selection_required',
        message: 'Select a Google account with userEmail.',
        accounts,
      });
    }
    const selected = preferredEmail
      ? resolved.tokens.find(token => token.email === preferredEmail)
      : resolved.tokens[0];
    if (!selected) {
      return res.json({
        ok: false,
        reason: 'google_oauth_required',
        message: 'The requested Google account is not connected with the required scopes.',
        accounts,
      });
    }
    return res.json({
      ok: true,
      accessToken: selected.accessToken,
      scopes: selected.scopes,
      accountEmail: selected.email,
    });
  }

  /**
   * Handle Google OAuth callback
   */
  private computerLoginToken(data: PublicOAuthResponse): string {
    if (typeof data.sessionId !== 'string' || !data.sessionId ||
        typeof data.csrfToken !== 'string' || !data.csrfToken ||
        typeof data.sessionExpiresAt !== 'string' || !(Date.parse(data.sessionExpiresAt) > Date.now())) {
      throw Error('The account server did not issue a computer session.');
    }
    return applicationSessionCredential(new URL(getPublicApiBaseUrl()).origin, {
      sessionId: data.sessionId, csrfToken: data.csrfToken, expiresAt: data.sessionExpiresAt,
    });
  }

  private async handleGoogleCallback(req: Request, res: Response) {
    try {
      const { code, state, error } = req.query;

      if (typeof state !== 'string' || typeof code !== 'string' && typeof error !== 'string') {
        return res.status(400).json({ error: 'Missing authorization code or state' });
      }

      // Verify state
      const session = await this.getOAuthRequestSession(state as string);

      if (!session || session.provider !== 'google') {
        return res.status(400).json({
          error: 'Invalid or expired state',
          message:
            'OAuth session has expired or is invalid. Please start the sign-in process again.',
          suggestion:
            'This usually happens when the authorization link is too old or the server was restarted.',
        });
      }

      // Google OAuth code exchange must happen in the public API. The desktop app must not
      // carry or depend on a reusable Google OAuth client secret.
      const googleClientConfig = UserOAuthRouter.resolveGoogleOAuthClientConfig(
        session.requestedScopes ?? GOOGLE_LOGIN_SCOPES
      );
      if (typeof error === 'string') {
        await this.removeOAuthRequestSession(state);
        return res.status(400).json({ error: 'Sign-in was cancelled or denied. Start sign-in again.' });
      }
      if (req.query.iss !== undefined && req.query.iss !== 'https://accounts.google.com') {
        return res.status(400).json({ error: 'Unexpected OAuth issuer' });
      }

      const requestedScopes = session.requestedScopes ?? GOOGLE_LOGIN_SCOPES;
      if (session.mailbox || googleClientConfig.credentialSource === 'gmail_send') {
        await this.removeOAuthRequestSession(state);
        const owner = await UserOAuthRouter.mailboxOwner(this.storageManager);
        if (!owner || session.mailbox?.owner !== owner.key || session.mailbox.sessionId !== owner.sessionId ||
            googleClientConfig.credentialSource !== 'gmail_send' || typeof code !== 'string') {
          return res.status(403).json({ error: 'Restart Gmail connection with the original Aglit account.' });
        }
        try {
          await UserOAuthRouter.exchangeMailbox(this.storageManager, owner, {
            oauthClientId: googleClientConfig.clientId, authorizationCode: code,
            redirectUri: session.oauthRedirectUri, email: session.mailbox.email,
          }, requestedScopes.filter(scope => GOOGLE_MONITORED_MAILBOX_SCOPES.includes(scope)));
        } catch {
          return res.status(502).json({ error: 'Gmail could not be connected. Please reconnect the mailbox.' });
        }
        return res.type('html').send(SuccessTemplates.oauth(code, state));
      }
      const connectGoogleWorkspace = !scopesMatchExactly(requestedScopes, GOOGLE_LOGIN_SCOPES);
      const requestPayload = {
        signupDeclaration: session.signupDeclaration,
        provider: 'google',
        computerId: await accountLoginComputerId(),
        connectGoogleWorkspace,
        authorizationCode: code as string,
        redirectUri: session.oauthRedirectUri,
        oauthClientId: googleClientConfig.clientId,
        oauthCredentialSource: googleClientConfig.credentialSource,
      };

      const workerResponse = await createDesktopPublicApiClient().request(
        '/users/create-with-oauth',
        requestPayload as PublicApiRouteInput<'/users/create-with-oauth'>,
        {
          signal: AbortSignal.timeout(10000),
        }
      );

      if (!workerResponse.ok) {
        const errorText = await workerResponse.text();
        const details = `public API responded with ${workerResponse.status}: ${errorText}`;
        console.error('❌ [UserOAuth] Public API Google OAuth exchange failed:', {
          message: details,
          redirectUri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
          serverPort: process.env.SERVER_PORT,
        });
        return res.status(500).json({
          error: 'Authentication failed',
          message: 'Failed to complete OAuth authentication through the public API',
          details,
        });
      }

      const workerData = (await workerResponse.json()) as PublicOAuthResponse;
      const user = workerData.user;
      if (!user || typeof user.id !== 'string' || typeof user.email !== 'string' ||
          typeof user.userId !== 'string' || !user.userId.trim() ||
          typeof workerData.sessionId !== 'string' || !workerData.sessionId.trim()) {
        throw new Error('No user data returned from public API');
      }

      const userSession = this.createGoogleUserSession({
        user: {
          id: user.id,
          userId: user.userId,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
        },
        accessToken: connectGoogleWorkspace && workerData.accessToken
          ? workerData.accessToken : this.computerLoginToken(workerData),
        refreshToken: connectGoogleWorkspace ? workerData.refreshToken : undefined,
        expiresIn: workerData.expiresIn,
        scopes: workerData.scopes,
        requestedScopes: session.requestedScopes,
        publicApiSession: {
          expiresAt: workerData.sessionExpiresAt,
          sessionId: workerData.sessionId,
          csrfToken: workerData.csrfToken,
        },
      });

      await this.saveBrowserSignIn(userSession);

      // Clean up OAuth session
      await this.removeOAuthRequestSession(state as string);

      // Return authentication successful HTML page using standardized template
      const authSuccessHtml = SuccessTemplates.oauth(code as string, state as string);

      res.setHeader('Content-Type', 'text/html');
      res.send(authSuccessHtml);
    } catch (error) {
      console.error('OAuth callback error:', error);
      res.status(500).json({ error: 'Authentication failed' });
    }
  }

  private async getFacebookAuthUrl(req: Request, res: Response) {
    try {
      const state = buildDesktopOAuthState('facebook');
      const redirectUrl = req.query.redirect as string;

      const session: OAuthRequestSession = {
        state,
        redirectUrl,
        signupDeclaration: req.query.signupDeclaration === 'age-and-terms-2026-12-14' ? 'age-and-terms-2026-12-14' : undefined,
        createdAt: new Date(),
        provider: 'facebook',
      };
      await this.storeOAuthRequestSession(session);

      const maxAgeMs = process.env.NODE_ENV === 'development' ? 2 * 60 * 60 * 1000 : 60 * 60 * 1000;
      await this.pruneOAuthRequestSessions(maxAgeMs);

      const authUrl = this.buildFacebookOAuthUrl(state);
      res.json({ authUrl });
    } catch (error) {
      console.error('Failed to generate Facebook auth URL:', error);
      res.status(500).json({ error: 'Failed to generate Facebook authorization URL' });
    }
  }

  private async handleFacebookCallback(req: Request, res: Response) {
    try {
      const { code, state, error } = req.query;

      if (typeof state !== 'string' || typeof code !== 'string' && typeof error !== 'string') {
        return res.status(400).json({ error: 'Missing authorization code or state' });
      }

      const session = await this.getOAuthRequestSession(state as string);
      if (!session || session.provider !== 'facebook') {
        return res.status(400).json({
          error: 'Invalid or expired state',
          message:
            'OAuth session has expired or is invalid. Please start the sign-in process again.',
        });
      }

      if (typeof error === 'string') {
        await this.removeOAuthRequestSession(state);
        return res.status(400).json({ error: 'Sign-in was cancelled or denied. Start sign-in again.' });
      }

      const requestPayload = {
        signupDeclaration: session.signupDeclaration,
        provider: 'facebook',
        computerId: await accountLoginComputerId(),
        authorizationCode: code as string,
        redirectUri: UserOAuthRouter.FACEBOOK_REDIRECT_URI,
      };

      const workerResponse = await createDesktopPublicApiClient().request(
        '/users/create-with-oauth',
        requestPayload as PublicApiRouteInput<'/users/create-with-oauth'>
      );

      if (!workerResponse.ok) {
        const errorText = await workerResponse.text();
        throw new Error(`Worker responded with ${workerResponse.status}: ${errorText}`);
      }

      const workerData = (await workerResponse.json()) as PublicOAuthResponse;
      const user = workerData.user;
      if (!user || typeof user.id !== 'string' || typeof user.email !== 'string' ||
          typeof user.userId !== 'string' || !user.userId.trim() ||
          typeof workerData.sessionId !== 'string' || !workerData.sessionId.trim()) {
        throw new Error('No user data returned from Cloudflare Worker');
      }

      const sessionId = randomBytes(32).toString('base64url');
      const now = new Date();
      const sessionExpiry = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      const tokenExpiresIn = workerData.expiresIn || 3600;
      const tokenExpiry = new Date(now.getTime() + tokenExpiresIn * 1000);

      const userSession: UserOAuthSession = {
        sessionId,
        user: {
          id: user.id,
          userId: user.userId,
          email: user.email,
          firstName: user.firstName || '',
          lastName: user.lastName || '',
          provider: 'facebook',
          providerId: user.id,
        },
        tokens: {
          accessToken: this.computerLoginToken(workerData),
          tokenType: 'Bearer',
          expiresAt: tokenExpiry.toISOString(),
          scopes: normalizeScopeList(workerData.scopes, FACEBOOK_LOGIN_SCOPES),
        },
        publicApiSession:
          typeof workerData.sessionId === 'string' && workerData.sessionId.trim().length > 0
            ? {
                sessionId: workerData.sessionId,
                csrfToken:
                  typeof workerData.csrfToken === 'string' && workerData.csrfToken.trim().length > 0
                    ? workerData.csrfToken
                    : undefined,
              }
            : undefined,
        session: {
          createdAt: now.toISOString(),
          lastActivity: now.toISOString(),
          expiresAt: workerData.sessionExpiresAt ?? sessionExpiry.toISOString(),
          isActive: true,
        },
      };

      await this.saveBrowserSignIn(userSession);

      await this.removeOAuthRequestSession(state as string);

      const authSuccessHtml = SuccessTemplates.oauth(code as string, state as string);
      res.setHeader('Content-Type', 'text/html');
      res.send(authSuccessHtml);
    } catch (error) {
      console.error('Facebook OAuth callback error:', error);
      res.status(500).json({ error: 'Authentication failed' });
    }
  }

  private async getMicrosoftAuthUrl(req: Request, res: Response) {
    try {
      let resolvedClientId = UserOAuthRouter.MICROSOFT_CLIENT_ID;
      let resolvedTenantId = UserOAuthRouter.MICROSOFT_TENANT_ID;
      let workerConfigError = '';

      try {
        const workerResponse = await createDesktopPublicApiClient().request(
          '/users/oauth/microsoft/client-config',
          {},
          {
            signal: AbortSignal.timeout(10000),
          }
        );

        if (workerResponse.ok) {
          const workerData = (await workerResponse.json()) as {clientId?: unknown; tenantId?: unknown};
          const candidateClientId =
            typeof workerData.clientId === 'string' ? workerData.clientId.trim() : '';
          const candidateTenantId =
            typeof workerData.tenantId === 'string' ? workerData.tenantId.trim() : '';
          if (candidateClientId) {
            resolvedClientId = candidateClientId;
          }
          if (candidateTenantId) {
            resolvedTenantId = candidateTenantId;
          }
        } else {
          const workerErrorText = await workerResponse.text();
          workerConfigError = `worker responded ${workerResponse.status}: ${workerErrorText}`;
        }
      } catch (workerError) {
        workerConfigError =
          workerError instanceof Error ? workerError.message : String(workerError);
      }

      if (!resolvedClientId) {
        const details = workerConfigError
          ? `Microsoft OAuth login is not configured (${workerConfigError})`
          : 'Microsoft OAuth login is not configured. Missing MICROSOFT client ID.';
        return res.status(503).json({
          error: 'Failed to generate Microsoft authorization URL',
          message: details,
        });
      }

      const state = randomBytes(32).toString('base64url');
      const redirectUrl = req.query.redirect as string;
      const pkcePair = createPkcePair();

      const session: OAuthRequestSession = {
        state,
        redirectUrl,
        signupDeclaration: req.query.signupDeclaration === 'age-and-terms-2026-12-14' ? 'age-and-terms-2026-12-14' : undefined,
        createdAt: new Date(),
        provider: 'microsoft',
        codeVerifier: pkcePair.verifier,
      };
      await this.storeOAuthRequestSession(session);

      const maxAgeMs = process.env.NODE_ENV === 'development' ? 2 * 60 * 60 * 1000 : 60 * 60 * 1000;
      await this.pruneOAuthRequestSessions(maxAgeMs);

      const authUrl = this.buildMicrosoftOAuthUrl(state, {
        clientId: resolvedClientId,
        tenantId: resolvedTenantId,
        codeChallenge: pkcePair.challenge,
      });
      res.json({ authUrl });
    } catch (error) {
      console.error('Failed to generate Microsoft auth URL:', error);
      res.status(500).json({
        error: 'Failed to generate Microsoft authorization URL',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async handleMicrosoftCallback(req: Request, res: Response) {
    try {
      const { code, state, error, error_description: errorDescription } = req.query;

      if (typeof error === 'string' && error.trim()) {
        return res.status(400).json({
          error: 'Authentication failed',
          message:
            typeof errorDescription === 'string' && errorDescription.trim()
              ? errorDescription
              : error,
        });
      }

      if (!code || !state) {
        return res.status(400).json({ error: 'Missing authorization code or state' });
      }

      const session = await this.getOAuthRequestSession(state as string);
      if (!session || session.provider !== 'microsoft') {
        return res.status(400).json({
          error: 'Invalid or expired state',
          message:
            'OAuth session has expired or is invalid. Please start the sign-in process again.',
        });
      }

      const workerResponse = await createDesktopPublicApiClient().request(
        '/users/create-with-oauth',
        {
          signupDeclaration: session.signupDeclaration,
          provider: 'microsoft',
          computerId: await accountLoginComputerId(),
          authorizationCode: code as string,
          redirectUri: UserOAuthRouter.MICROSOFT_REDIRECT_URI,
          codeVerifier: session.codeVerifier,
        }
      );

      if (!workerResponse.ok) {
        const errorText = await workerResponse.text();
        throw new Error(`Worker responded with ${workerResponse.status}: ${errorText}`);
      }

      const workerData = (await workerResponse.json()) as PublicOAuthResponse;
      const user = workerData.user;
      if (!user || typeof user.id !== 'string' || typeof user.email !== 'string' ||
          typeof user.userId !== 'string' || !user.userId.trim() ||
          typeof workerData.sessionId !== 'string' || !workerData.sessionId.trim()) {
        throw new Error('No user data returned from Cloudflare Worker');
      }

      const sessionId = randomBytes(32).toString('base64url');
      const now = new Date();
      const sessionExpiry = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      const tokenExpiresIn = workerData.expiresIn || 3600;
      const tokenExpiry = new Date(now.getTime() + tokenExpiresIn * 1000);

      const userSession: UserOAuthSession = {
        sessionId,
        user: {
          id: user.id,
          userId: user.userId,
          email: user.email,
          firstName: user.firstName || '',
          lastName: user.lastName || '',
          provider: 'microsoft',
          providerId: user.id,
        },
        tokens: {
          accessToken: this.computerLoginToken(workerData),
          tokenType: 'Bearer',
          expiresAt: tokenExpiry.toISOString(),
          scopes: normalizeScopeList(workerData.scopes, MICROSOFT_LOGIN_SCOPES),
        },
        publicApiSession:
          typeof workerData.sessionId === 'string' && workerData.sessionId.trim().length > 0
            ? {
                sessionId: workerData.sessionId,
                csrfToken:
                  typeof workerData.csrfToken === 'string' && workerData.csrfToken.trim().length > 0
                    ? workerData.csrfToken
                    : undefined,
              }
            : undefined,
        session: {
          createdAt: now.toISOString(),
          lastActivity: now.toISOString(),
          expiresAt: workerData.sessionExpiresAt ?? sessionExpiry.toISOString(),
          isActive: true,
        },
      };

      await this.saveBrowserSignIn(userSession);

      await this.removeOAuthRequestSession(state as string);

      const authSuccessHtml = SuccessTemplates.oauth(code as string, state as string);
      res.setHeader('Content-Type', 'text/html');
      res.send(authSuccessHtml);
    } catch (error) {
      console.error('Microsoft OAuth callback error:', error);
      res.status(500).json({ error: 'Authentication failed' });
    }
  }

  private async getXAuthUrl(req: Request, res: Response) {
    try {
      const redirectUrl = req.query.redirect as string;
      const workerResponse = await createDesktopPublicApiClient().request(
        '/users/oauth/x/request-token',
        {
          callbackUrl: UserOAuthRouter.X_REDIRECT_URI,
        }
      );

      if (!workerResponse.ok) {
        const errorText = await workerResponse.text();
        throw new Error(`Worker responded with ${workerResponse.status}: ${errorText}`);
      }

      const workerData = (await workerResponse.json()) as PublicApiComponents['schemas']['PublicApiXRequestTokenResponse'];
      const oauthToken = workerData.oauthToken?.trim();
      const oauthTokenSecret = workerData.oauthTokenSecret?.trim();
      const authUrl = workerData.authUrl?.trim();

      if (!oauthToken || !oauthTokenSecret || !authUrl) {
        throw new Error('X request token response was missing required fields');
      }

      const session: OAuthRequestSession = {
        state: oauthToken,
        redirectUrl,
        signupDeclaration: req.query.signupDeclaration === 'age-and-terms-2026-12-14' ? 'age-and-terms-2026-12-14' : undefined,
        createdAt: new Date(),
        provider: 'x',
        oauthTokenSecret,
      };
      await this.storeOAuthRequestSession(session);

      const maxAgeMs = process.env.NODE_ENV === 'development' ? 2 * 60 * 60 * 1000 : 60 * 60 * 1000;
      await this.pruneOAuthRequestSessions(maxAgeMs);

      res.json({ authUrl });
    } catch (error) {
      console.error('Failed to generate X auth URL:', error);
      res.status(500).json({ error: 'Failed to generate X authorization URL' });
    }
  }

  private async handleXCallback(req: Request, res: Response) {
    try {
      const {
        oauth_token: oauthToken,
        oauth_verifier: oauthVerifier,
        denied,
        error,
        error_description: errorDescription,
      } = req.query;

      if (typeof error === 'string' && error.trim()) {
        return res.status(400).json({
          error: 'Authentication failed',
          message: errorDescription || error,
        });
      }

      if (typeof denied === 'string' && denied.trim()) {
        return res.status(400).json({
          error: 'Authentication failed',
          message: 'X authorization was denied.',
        });
      }

      if (!oauthToken || !oauthVerifier) {
        return res.status(400).json({ error: 'Missing oauth_token or oauth_verifier' });
      }

      const session = await this.getOAuthRequestSession(oauthToken as string);
      if (!session || session.provider !== 'x') {
        return res.status(400).json({
          error: 'Invalid or expired oauth_token',
          message:
            'OAuth session has expired or is invalid. Please start the sign-in process again.',
        });
      }

      if (!session.oauthTokenSecret) {
        return res.status(400).json({
          error: 'Missing request token secret',
          message: 'The X OAuth request is missing its temporary token secret. Please try again.',
        });
      }

      const workerResponse = await createDesktopPublicApiClient().request(
        '/users/create-with-oauth',
        {
          signupDeclaration: session.signupDeclaration,
          provider: 'x',
          computerId: await accountLoginComputerId(),
          oauthToken: oauthToken as string,
          oauthVerifier: oauthVerifier as string,
          oauthTokenSecret: session.oauthTokenSecret,
        }
      );

      if (!workerResponse.ok) {
        const errorText = await workerResponse.text();
        throw new Error(`Worker responded with ${workerResponse.status}: ${errorText}`);
      }

      const workerData = (await workerResponse.json()) as PublicOAuthResponse;
      const user = workerData.user;
      if (!user || typeof user.id !== 'string' || typeof user.email !== 'string' ||
          typeof user.userId !== 'string' || !user.userId.trim() ||
          typeof workerData.sessionId !== 'string' || !workerData.sessionId.trim()) {
        throw new Error('No user data returned from Cloudflare Worker');
      }

      const sessionId = randomBytes(32).toString('base64url');
      const now = new Date();
      const sessionExpiry = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      const tokenExpiresIn =
        typeof workerData.expiresIn === 'number' && workerData.expiresIn > 0
          ? workerData.expiresIn
          : 365 * 24 * 60 * 60;
      const tokenExpiry = new Date(now.getTime() + tokenExpiresIn * 1000);

      const userSession: UserOAuthSession = {
        sessionId,
        user: {
          id: user.id,
          userId: user.userId,
          email: user.email,
          firstName: user.firstName || '',
          lastName: user.lastName || '',
          provider: 'x',
          providerId: user.id,
        },
        tokens: {
          accessToken: this.computerLoginToken(workerData),
          tokenType: 'Bearer',
          expiresAt: tokenExpiry.toISOString(),
          scopes: normalizeScopeList(workerData.scopes, X_LOGIN_SCOPES),
        },
        publicApiSession:
          typeof workerData.sessionId === 'string' && workerData.sessionId.trim().length > 0
            ? {
                sessionId: workerData.sessionId,
                csrfToken:
                  typeof workerData.csrfToken === 'string' && workerData.csrfToken.trim().length > 0
                    ? workerData.csrfToken
                    : undefined,
              }
            : undefined,
        session: {
          createdAt: now.toISOString(),
          lastActivity: now.toISOString(),
          expiresAt: workerData.sessionExpiresAt ?? sessionExpiry.toISOString(),
          isActive: true,
        },
      };

      await this.saveBrowserSignIn(userSession);

      await this.removeOAuthRequestSession(oauthToken as string);

      const authSuccessHtml = SuccessTemplates.oauth(oauthToken as string, oauthVerifier as string);
      res.setHeader('Content-Type', 'text/html');
      res.send(authSuccessHtml);
    } catch (error) {
      console.error('X OAuth callback error:', error);
      res.status(500).json({ error: 'Authentication failed' });
    }
  }

  /**
   * Get Apple OAuth authorization URL
   * Apple Sign In uses the web flow - user is redirected to Apple, then to our web callback,
   * which then redirects back to the desktop app via the Cloudflare Worker endpoint.
   */
  private async getAppleAuthUrl(req: Request, res: Response) {
    try {
      if (!APPLE_CLIENT_ID) {
        return res.status(501).json({
          error: 'Apple Sign In not configured',
          message: 'Apple Client ID (Services ID) is not configured on this server.',
        });
      }

      const state = `apple::desktop::${randomBytes(32).toString('base64url')}`;
      const redirectUrl = req.query.redirect as string;

      // Store session for callback validation (shared with Google OAuth sessions)
      const session: OAuthRequestSession = {
        state,
        redirectUrl,
        signupDeclaration: req.query.signupDeclaration === 'age-and-terms-2026-12-14' ? 'age-and-terms-2026-12-14' : undefined,
        createdAt: new Date(),
        provider: 'apple',
      };
      await this.storeOAuthRequestSession(session);

      // Build Apple OAuth URL
      // response_mode=form_post is required for web - Apple POSTs the response to the callback
      // Our Cloudflare Worker at /auth/apple/callback handles the POST and redirects to web app
      const appleAuthParams = new URLSearchParams({
        client_id: APPLE_CLIENT_ID,
        redirect_uri: APPLE_OAUTH_REDIRECT_URI,
        response_type: 'code id_token',
        scope: 'name email',
        state,
        response_mode: 'form_post',
      });

      const authUrl = `https://appleid.apple.com/auth/authorize?${appleAuthParams.toString()}`;

      res.json({ authUrl });
    } catch (error) {
      console.error('Failed to generate Apple auth URL:', error);
      res.status(500).json({ error: 'Failed to generate Apple authorization URL' });
    }
  }

  /**
   * Poll for Apple OAuth completion
   * The web app will handle the actual token exchange with the Cloudflare Worker.
   * The desktop app just needs to poll /oauth/user to check if authentication succeeded.
   * This endpoint is a no-op since the actual work happens in the web app.
   */
  private async pollAppleAuth(req: Request, res: Response) {
    try {
      const { state } = req.query;

      if (!state || typeof state !== 'string') {
        return res.status(400).json({ error: 'Missing state parameter' });
      }

      // Check if we have a session for this state
      const session = await this.getOAuthRequestSession(state);
      if (!session) {
        return res.json({
          status: 'pending',
          message: 'Waiting for Apple Sign In completion...',
        });
      }

      // The actual authentication happens in the web app.
      // The desktop app should poll /oauth/user to check for the authenticated user.
      res.json({
        status: 'waiting',
        message:
          'Complete Sign In with Apple in your browser, then the app will update automatically.',
      });
    } catch (error) {
      console.error('Apple OAuth poll error:', error);
      res.status(500).json({ error: 'Failed to check Apple authentication status' });
    }
  }

  /**
   * Handle Apple OAuth callback from desktop deep link (aglit-ai://oauth/apple/callback)
   * This receives the id_token and creates a user session directly in the desktop app.
   */
  private async handleAppleCallback(req: Request, res: Response) {
    try {
      const { idToken, authorizationCode, state, firstName, lastName } = req.body;

      if (!idToken) {
        return res.status(400).json({ error: 'Missing id_token' });
      }

      const session = typeof state === 'string' ? await this.getOAuthRequestSession(state) : null;
      if (!session || session.provider !== 'apple') {
        return res.status(400).json({ error: 'Invalid or expired state' });
      }
      await this.removeOAuthRequestSession(state);

      // Call the Cloudflare Worker API to validate the token and get/create the user
      const response = await createDesktopPublicApiClient().request('/users/create-with-oauth', {
        signupDeclaration: session.signupDeclaration,
        provider: 'apple',
        computerId: await accountLoginComputerId(),
        identityToken: idToken,
        authorizationCode: authorizationCode || undefined,
        redirectUri: APPLE_OAUTH_REDIRECT_URI,
        firstName: firstName || undefined,
        lastName: lastName || undefined,
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('🍎 [OAuth] Cloudflare API error:', response.status, errorText);
        return res.status(response.status).json({ error: errorText || 'Apple Sign In failed' });
      }

      const data = (await response.json()) as PublicOAuthResponse;

      if (!data.user || typeof data.user.id !== 'string' || typeof data.user.email !== 'string' ||
          typeof data.user.userId !== 'string' || !data.user.userId.trim() ||
          typeof data.sessionId !== 'string' || !data.sessionId.trim()) {
        return res.status(500).json({ error: 'Invalid response from authentication server' });
      }

      const userSession: UserOAuthSession = {
        sessionId: data.sessionId,
        user: {
          ...data.user,
          userId: data.user.userId,
          provider: 'apple',
          providerId: data.user.id,
        },
        session: {
          isActive: true,
          createdAt: new Date().toISOString(),
          expiresAt: data.sessionExpiresAt ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(), // 30 days
          lastActivity: new Date().toISOString(),
        },
        tokens: {
          accessToken: this.computerLoginToken(data),
          tokenType: 'Bearer',
          expiresAt: data.accessTokenExpiresAt || new Date(Date.now() + 3600 * 1000).toISOString(),
          scopes: ['email', 'name'],
        },
        publicApiSession: {
          sessionId: data.sessionId,
          csrfToken:
            typeof data.csrfToken === 'string' && data.csrfToken.trim().length > 0
              ? data.csrfToken
              : undefined,
        },
      };

      await this.saveBrowserSignIn(userSession);

      // Set session cookie
      res.cookie('session_id', data.sessionId, {
        httpOnly: true,
        secure: false, // localhost is not HTTPS
        sameSite: 'lax',
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      });

      res.json({ success: true, user: data.user });
    } catch (error) {
      console.error('Apple OAuth callback error:', error);
      res.status(500).json({ error: 'Failed to process Apple Sign In callback' });
    }
  }

  /**
   * Get current authenticated user with automatic session refresh
   */
  private async getCurrentUser(req: Request, res: Response) {
    try {
      const computerUse = process.argv.includes('--computer-use');
      const application = computerUse ? await currentApplicationAuthorization(this.storageManager) : null;
      if (computerUse && !application) return res.status(401).json({ error: 'Aglit account session expired. Sign in again.' });
      if(selectedAccountServerOrigin())await this.loadUnifiedStorage();
      if (!this.unifiedStorage) {
        await this.loadUnifiedStorage();
      }

      let userSession: UserOAuthSession | null = null;
      const sessionId = req.cookies?.session_id;

      if (sessionId && this.unifiedStorage) {
        // REST call with cookie - look up specific session
        userSession = this.unifiedStorage.userSessions[sessionId] || null;
      }

      if (!userSession && this.unifiedStorage) {
        // IPC call without cookie - use the single explicit active desktop session.
        userSession = OAuthStorageHelper.getExplicitCurrentSession(this.unifiedStorage);
      }
      if (application) {
        if (sessionId && sessionId !== application.session.sessionId)
          return res.status(401).json({ error: 'Aglit account session changed. Sign in again.' });
        userSession = application.session;
      }

      if (!userSession) {
        return res.status(204).json({});
      }

      // Only check if session is explicitly marked as inactive (from failed refresh token validation)
      // Don't remove sessions based on time alone - let refresh token validation decide
      if (!userSession.session.isActive) {
        return res.status(401).json({ error: 'Session expired' });
      }

      // Check if session needs refresh and attempt it
      try {
        if (!application) userSession = await this.refreshSessionIfNeeded(userSession);
      } catch (error) {
        console.error('❌ [UserOAuth] Session refresh failed:', error);
        // Continue with existing session if refresh fails
      }

      let payload: { user?: Record<string, unknown> } | null = null;
      try {
        const publicApiHeaders = await this.buildPublicApiAuthHeaders(userSession);
        const response = publicApiHeaders
          ? await createDesktopPublicApiClient().request(
              '/users/me',
              {},
              {
                headers: publicApiHeaders,
                signal: AbortSignal.timeout(7000),
              }
            )
          : null;
        if (application && response?.status === 401)
          return res.status(401).json({ error: await accountSessionRejectionMessage(response) });
        payload = response?.ok
          ? ((await response.json()) as { user?: Record<string, unknown> })
          : null;
      } catch (error) {
        console.warn('⚠️ [UserOAuth] Failed to fetch /users/me; using local session data', {
          error: error instanceof Error ? error.message : String(error),
          email: userSession.user.email,
        });
      }
      const baseUser = payload?.user
        ? {
            ...userSession.user,
            id: typeof payload.user.id === 'string' ? payload.user.id : userSession.user.id,
            userId:
              typeof payload.user.userId === 'string'
                ? payload.user.userId
                : userSession.user.userId,
            email:
              typeof payload.user.email === 'string' ? payload.user.email : userSession.user.email,
            firstName:
              typeof payload.user.firstName === 'string'
                ? payload.user.firstName
                : userSession.user.firstName,
            lastName:
              typeof payload.user.lastName === 'string'
                ? payload.user.lastName
                : userSession.user.lastName,
            picture: typeof payload.user.picture === 'string' ? payload.user.picture : undefined,
          }
        : userSession.user;

      let companyAssociation: AssociatedCompanyInfo | null = null;
      if (
        payload?.user &&
        typeof payload.user.company === 'object' &&
        payload.user.company !== null &&
        typeof (payload.user.company as any).companyId === 'string'
      ) {
        companyAssociation = {
          companyId: (payload.user.company as any).companyId,
          ...(typeof (payload.user.company as any).companyName === 'string'
            ? { companyName: (payload.user.company as any).companyName }
            : {}),
          ...(typeof (payload.user.company as any).organizationId === 'string'
            ? { organizationId: (payload.user.company as any).organizationId }
            : {}),
        };
      } else if (!application) {
        try {
          companyAssociation = await this.getCompanyAssociationFromPublicApi(
            userSession.tokens.accessToken,
            baseUser.email
          );
        } catch (error) {
          console.warn(
            '⚠️ [UserOAuth] Failed to fetch company association; using local user only',
            {
              error: error instanceof Error ? error.message : String(error),
              email: baseUser.email,
            }
          );
        }
      }
      const spoof = await this.getEffectiveSpoofState(userSession);
      const userResponse = companyAssociation
        ? {
            ...baseUser,
            company: companyAssociation,
          }
        : baseUser;

      res.json({
        user: userResponse,
        spoofing: {
          active: Boolean(spoof?.spoofToken),
          targetEmail: spoof?.targetEmail || null,
          actorEmail: userSession.user.email,
          expiresAt: spoof?.expiresAt || null,
        },
      });
    } catch (error) {
      console.error('Get current user error:', error);
      res.status(500).json({ error: 'Failed to get user information' });
    }
  }

  private async getCurrentActiveSession(): Promise<UserOAuthSession | null> {
    if(selectedAccountServerOrigin())await this.loadUnifiedStorage();
    if (!this.unifiedStorage) {
      await this.loadUnifiedStorage();
    }
    if (!this.unifiedStorage) {
      return null;
    }

    const session = OAuthStorageHelper.getExplicitCurrentSession(this.unifiedStorage);
    if (!session || !session.session.isActive) {
      return null;
    }

    try {
      const refreshed = await this.refreshSessionIfNeeded(session);
      if (this.unifiedStorage) {
        this.unifiedStorage.userSessions[refreshed.sessionId] = refreshed;
        await this.persistUnifiedStorage();
      }
      return refreshed;
    } catch {
      return session;
    }
  }

  private async proxyAuthenticatedPublicApiRequest(
    res: Response,
    route: string,
    input: unknown,
    options?: {
      timeoutMs?: number;
      authRequiredMessage?: string;
      failureMessage?: string;
    }
  ) {
    try {
      const response = await this.requestAuthenticatedPublicApi(route, input, options);
      return res.status(response.status).json(response.payload);
    } catch (error) {
      return res.status(500).json({
        error: options?.failureMessage ?? 'Failed to proxy public API request',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async proxyCompanyApi(
    req: Request,
    res: Response,
    options: {
      route:
        | '/companies/join-requests'
        | '/companies/join-requests/pending'
        | '/companies/join-requests/:requestId/approve'
        | '/companies/join-requests/:requestId/reject';
      input:
        | {
            companyId: string;
          }
        | {
            companyId: string;
            scopeType: 'organization' | 'team';
            scopeId: string;
            organizationId?: string;
          }
        | {
            requestId: string;
          }
        | {
            requestId: string;
            reason?: string;
          };
    }
  ) {
    try {
      const session = await this.getCurrentActiveSession();
      if (!session?.tokens?.accessToken) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const accessToken = session.tokens.accessToken.startsWith('Bearer ')
        ? session.tokens.accessToken
        : `Bearer ${session.tokens.accessToken}`;
      const publicApiHeaders = await this.buildPublicApiAuthHeaders(session);
      const response = await createDesktopPublicApiClient().request(
        options.route as never,
        options.input as never,
        {
          headers: publicApiHeaders ?? createBearerAuthHeaders(accessToken),
          signal: AbortSignal.timeout(10000),
        }
      );

      const text = await response.text();
      const payload = text.length > 0 ? JSON.parse(text) : {};
      return res.status(response.status).json(payload);
    } catch (error) {
      return res.status(500).json({
        error: 'Failed to proxy company request',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async getCompanyRoles(_req: Request, res: Response) {
    try {
      const session = await this.getCurrentActiveSession();
      if (!session?.tokens?.accessToken) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const publicApiHeaders = await this.buildPublicApiAuthHeaders(session);
      const response = await createDesktopPublicApiClient().request(
        '/companies/me/roles',
        {},
        {
          headers: publicApiHeaders,
          signal: AbortSignal.timeout(10000),
        }
      );

      const text = await response.text();
      const payload = text.length > 0 ? JSON.parse(text) : {};
      if (!response.ok && response.status >= 500) {
        console.warn(
          '⚠️ [UserOAuthRouter] Failed to load company roles from public API, falling back to empty roles:',
          response.status,
          payload
        );
        return res.json({
          success: true,
          roles: [],
          degraded: true,
        });
      }
      return res.status(response.status).json(payload);
    } catch (error) {
      console.warn(
        '⚠️ [UserOAuthRouter] Failed to load company roles, falling back to empty roles:',
        error
      );
      return res.json({
        success: true,
        roles: [],
        degraded: true,
      });
    }
  }

  private async getRemoteDevices(_req: Request, res: Response) {
    try {
      const response = await this.requestAuthenticatedPublicApi('/users/me/devices', {}, {});

      const payload =
        response.payload && typeof response.payload === 'object' ? response.payload : {};
      return res.status(response.status).json(payload);
    } catch (error) {
      return res.status(500).json({
        error: 'Failed to load remote devices',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async registerRemoteDevice(req: Request, res: Response) {
    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/devices',
      {
        ...(req.body ?? {}),
      },
      {
        failureMessage: 'Failed to register remote device',
      }
    );
  }

  private async createPushDiagnostic(req: Request, res: Response) {
    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/push/diagnostic',
      {
        ...(req.body ?? {}),
      },
      {
        failureMessage: 'Failed to write push diagnostic',
      }
    );
  }

  private async registerPushDevice(req: Request, res: Response) {
    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/push/devices',
      {
        ...(req.body ?? {}),
      },
      {
        failureMessage: 'Failed to register push device',
      }
    );
  }

  private async getCompanyOverview(req: Request, res: Response) {
    const companyId = typeof req.query.companyId === 'string' ? req.query.companyId.trim() : '';
    if (!companyId) {
      return res.status(400).json({ success: false, error: 'companyId is required' });
    }
    const limit =
      typeof req.query.limit === 'string' && req.query.limit.trim().length > 0
        ? Number.parseInt(req.query.limit.trim(), 10)
        : 25;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor.trim() : '';
    const isFirstPage = cursor.length === 0;

    try {
      const session = await this.getCurrentActiveSession();
      if (!session?.tokens?.accessToken) {
        return res.status(401).json({ success: false, error: 'Authentication required' });
      }
      const publicApiHeaders = await this.buildPublicApiAuthHeaders(session);
      const publicApiClient = createDesktopPublicApiClient();
      const fetchCompanyRoute = async <
        Path extends
          | '/companies/members'
          | '/companies/join-options'
          | '/companies/join-requests'
          | '/companies/me/roles',
      >(
        path: Path,
        input:
          | {
              companyId: string;
              limit?: number;
              cursor?: string | number;
            }
          | {
              companyId: string;
            }
          | Record<string, never>,
        timeoutMs: number
      ): Promise<globalThis.Response | null> => {
        try {
          return await publicApiClient.request(path as never, input as never, {
            headers: publicApiHeaders,
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch {
          return null;
        }
      };
      const parseJsonSafe = async (
        response: globalThis.Response | null
      ): Promise<{ data: Record<string, unknown>; parsed: boolean }> => {
        if (!response) {
          return { data: {}, parsed: true };
        }
        try {
          const text = await response.text();
          if (!text || text.trim().length === 0) {
            return { data: {}, parsed: true };
          }
          const parsed = JSON.parse(text);
          if (typeof parsed === 'object' && parsed !== null) {
            return { data: parsed as Record<string, unknown>, parsed: true };
          }
          return { data: {}, parsed: false };
        } catch {
          return { data: {}, parsed: false };
        }
      };
      const errorPayload = (fallback: string, data: Record<string, unknown>) =>
        Object.keys(data).length > 0 ? data : { success: false, error: fallback };

      const membersPromise = fetchCompanyRoute(
        '/companies/members',
        {
          companyId,
          limit: Math.max(1, Math.min(Number.isFinite(limit) ? limit : 25, 100)),
          ...(cursor ? { cursor } : {}),
        },
        8000
      );
      const joinOptionsPromise = isFirstPage
        ? fetchCompanyRoute('/companies/join-options', { companyId }, 7000)
        : Promise.resolve(null);
      const joinRequestsPromise = isFirstPage
        ? fetchCompanyRoute('/companies/join-requests', { companyId }, 7000)
        : Promise.resolve(null);
      const rolesPromise = isFirstPage
        ? fetchCompanyRoute('/companies/me/roles', {}, 7000)
        : Promise.resolve(null);

      const [membersResponse, joinOptionsResponse, joinRequestsResponse, rolesResponse] =
        await Promise.all([membersPromise, joinOptionsPromise, joinRequestsPromise, rolesPromise]);
      const [membersParsed, joinOptionsParsed, joinRequestsParsed, rolesParsed] = await Promise.all(
        [
          parseJsonSafe(membersResponse),
          parseJsonSafe(joinOptionsResponse),
          parseJsonSafe(joinRequestsResponse),
          parseJsonSafe(rolesResponse),
        ]
      );

      if (membersResponse && !membersResponse.ok && membersResponse.status < 500) {
        return res
          .status(membersResponse.status)
          .json(errorPayload('Failed to load company members.', membersParsed.data));
      }
      if (joinOptionsResponse && !joinOptionsResponse.ok && joinOptionsResponse.status < 500) {
        return res
          .status(joinOptionsResponse.status)
          .json(errorPayload('Failed to load join options.', joinOptionsParsed.data));
      }
      if (joinRequestsResponse && !joinRequestsResponse.ok && joinRequestsResponse.status < 500) {
        return res
          .status(joinRequestsResponse.status)
          .json(errorPayload('Failed to load join requests.', joinRequestsParsed.data));
      }
      if (rolesResponse && !rolesResponse.ok && rolesResponse.status < 500) {
        return res
          .status(rolesResponse.status)
          .json(errorPayload('Failed to load company roles.', rolesParsed.data));
      }

      const fallbackJoinOptions = {
        success: true,
        companyId,
        myRoles: [] as string[],
        myMemberships: [] as unknown[],
        organizations: [{ organizationId: 'Default', memberCount: 0, isMember: true }],
        teams: [{ teamId: 'Default', organizationId: 'Default', memberCount: 0, isMember: true }],
      };

      return res.json({
        success: true,
        companyId,
        users:
          membersResponse?.ok && Array.isArray(membersParsed.data.users)
            ? (membersParsed.data.users as unknown[])
            : [],
        usersTotalCount:
          membersResponse?.ok && typeof membersParsed.data.totalCount === 'number'
            ? membersParsed.data.totalCount
            : 0,
        usersPagination:
          membersResponse?.ok && membersParsed.parsed && membersParsed.data.pagination
            ? membersParsed.data.pagination
            : null,
        ...(isFirstPage
          ? {
              joinOptions:
                joinOptionsResponse?.ok && joinOptionsParsed.parsed
                  ? joinOptionsParsed.data
                  : fallbackJoinOptions,
            }
          : {}),
        ...(isFirstPage
          ? {
              joinRequests: Array.isArray(joinRequestsParsed.data.requests)
                ? joinRequestsParsed.data.requests
                : [],
            }
          : {}),
        ...(isFirstPage
          ? {
              adminJoinRequests: Array.isArray(joinRequestsParsed.data.adminRequests)
                ? joinRequestsParsed.data.adminRequests
                : [],
            }
          : {}),
        ...(isFirstPage
          ? {
              canReviewJoinRequests: Boolean(joinRequestsParsed.data.canReviewJoinRequests),
            }
          : {}),
        ...(isFirstPage
          ? {
              roles: Array.isArray(rolesParsed.data.roles) ? rolesParsed.data.roles : [],
            }
          : {}),
      });
    } catch (error) {
      return res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to load company overview',
      });
    }
  }

  private async submitJoinRequest(req: Request, res: Response) {
    return this.proxyCompanyApi(req, res, {
      route: '/companies/join-requests',
      input: {
        ...(req.body ?? {}),
      },
    });
  }

  private async getPendingJoinApprovals(req: Request, res: Response) {
    const companyId = typeof req.query.companyId === 'string' ? req.query.companyId.trim() : '';
    if (!companyId) {
      return res.status(400).json({ success: false, error: 'companyId is required' });
    }
    return this.proxyCompanyApi(req, res, {
      route: '/companies/join-requests/pending',
      input: {
        companyId,
      },
    });
  }

  private async approveJoinRequest(req: Request, res: Response) {
    const requestId = typeof req.params.requestId === 'string' ? req.params.requestId.trim() : '';
    if (!requestId) {
      return res.status(400).json({ success: false, error: 'requestId is required' });
    }
    return this.proxyCompanyApi(req, res, {
      route: '/companies/join-requests/:requestId/approve',
      input: {
        requestId,
        ...(req.body ?? {}),
      },
    });
  }

  private async rejectJoinRequest(req: Request, res: Response) {
    const requestId = typeof req.params.requestId === 'string' ? req.params.requestId.trim() : '';
    if (!requestId) {
      return res.status(400).json({ success: false, error: 'requestId is required' });
    }
    return this.proxyCompanyApi(req, res, {
      route: '/companies/join-requests/:requestId/reject',
      input: {
        requestId,
        ...(req.body ?? {}),
      },
    });
  }

  private async getSpoofStatus(_req: Request, res: Response) {
    const session = await this.getCurrentActiveSession();
    if (!session) {
      return res.json({ success: true, active: false, targetEmail: null, actorEmail: null });
    }

    if (!this.isAglitEmployeeEmail(session.user.email)) {
      await this.setSpoofState(null);
      return res.json({
        success: true,
        active: false,
        targetEmail: null,
        actorEmail: session.user.email,
      });
    }

    const spoof = await this.getSpoofState(session.user.email);
    return res.json({
      success: true,
      active: Boolean(spoof?.spoofToken),
      targetEmail: spoof?.targetEmail || null,
      actorEmail: session.user.email,
      activatedAt: spoof?.activatedAt || null,
      expiresAt: spoof?.expiresAt || null,
    });
  }

  private async startSpoof(req: Request, res: Response) {
    const session = await this.getCurrentActiveSession();
    if (!session) {
      return res.status(401).json({ success: false, error: 'Authentication required' });
    }
    if (!this.isAglitEmployeeEmail(session.user.email)) {
      return res
        .status(403)
        .json({ success: false, error: `Spoofing is restricted to ${getInternalAdminEmail()}.` });
    }

    const targetEmail =
      req.body && typeof req.body.userEmail === 'string'
        ? req.body.userEmail.trim().toLowerCase()
        : '';
    if (!targetEmail || !targetEmail.includes('@')) {
      return res.status(400).json({ success: false, error: 'Valid userEmail is required.' });
    }

    const publicApiClient = createDesktopPublicApiClient() as unknown as {
      request: (path: string, input: unknown, options?: unknown) => Promise<globalThis.Response>;
    };
    const response = await publicApiClient.request(
      '/spoof/current',
      { targetEmail },
      {
        headers: await this.buildPublicApiAuthHeaders(session, { useActorToken: true }),
        signal: AbortSignal.timeout(10000),
      }
    );
    const payload = (await response.json().catch(() => null)) as {
      success?: boolean;
      spoofToken?: string;
      expiresAt?: string | null;
      actor?: { email?: string };
      subject?: { email?: string };
      error?: string;
      message?: string;
    } | null;
    if (!response.ok || !payload?.success || !payload.spoofToken || !payload.subject?.email) {
      return res.status(response.status || 500).json({
        success: false,
        error: payload?.error || payload?.message || 'Failed to start spoofing',
      });
    }

    await this.setSpoofState({
      actorEmail: (payload.actor?.email || session.user.email).trim().toLowerCase(),
      targetEmail: payload.subject.email.trim().toLowerCase(),
      spoofToken: payload.spoofToken,
      activatedAt: new Date().toISOString(),
      expiresAt: payload.expiresAt ?? undefined,
    });
    return res.json({
      success: true,
      active: true,
      targetEmail: payload.subject.email.trim().toLowerCase(),
      actorEmail: payload.actor?.email || session.user.email,
      expiresAt: payload.expiresAt ?? null,
    });
  }

  private async stopSpoof(_req: Request, res: Response) {
    const session = await this.getCurrentActiveSession();
    if (!session) {
      return res.status(401).json({ success: false, error: 'Authentication required' });
    }
    if (!this.isAglitEmployeeEmail(session.user.email)) {
      await this.setSpoofState(null);
      return res
        .status(403)
        .json({ success: false, error: `Spoofing is restricted to ${getInternalAdminEmail()}.` });
    }

    const spoof = await this.getSpoofState(session.user.email);
    try {
      if (spoof?.spoofToken) {
        const publicApiClient = createDesktopPublicApiClient() as unknown as {
          request: (
            path: string,
            input: unknown,
            options?: unknown
          ) => Promise<globalThis.Response>;
        };
        await publicApiClient.request(
          '/spoof/current',
          {},
          {
            headers: createBearerAuthHeaders(spoof.spoofToken),
            signal: AbortSignal.timeout(10000),
          }
        );
      }
    } catch (error) {
      console.warn('⚠️ [UserOAuthRouter] Failed to revoke spoof token:', error);
    }

    await this.setSpoofState(null);
    return res.json({
      success: true,
      active: false,
      targetEmail: null,
      actorEmail: session.user.email,
    });
  }

  private async getCompanyAssociationFromPublicApi(
    accessToken: string,
    userEmail: string
  ): Promise<AssociatedCompanyInfo | null> {
    const normalizedToken = accessToken.startsWith('Bearer ')
      ? accessToken
      : `Bearer ${accessToken}`;
    try {
      const response = await createDesktopPublicApiClient().request(
        '/users/me',
        {},
        {
          headers: createBearerAuthHeaders(normalizedToken),
          signal: AbortSignal.timeout(5000),
        }
      );
      if (!response.ok) {
        return deriveBuiltinCompanyAssociation(userEmail);
      }

      const payload = (await response.json()) as {
        user?: {
          company?: {
            companyId?: unknown;
            companyName?: unknown;
            organizationId?: unknown;
          };
        };
      };
      const company = payload?.user?.company;
      if (
        !company ||
        typeof company.companyId !== 'string' ||
        company.companyId.trim().length === 0
      ) {
        return deriveBuiltinCompanyAssociation(userEmail);
      }

      const companyId = company.companyId.trim();
      const companyName =
        typeof company.companyName === 'string' && company.companyName.trim().length > 0
          ? company.companyName.trim()
          : companyId;
      const organizationId =
        typeof company.organizationId === 'string' && company.organizationId.trim().length > 0
          ? company.organizationId.trim()
          : undefined;

      return {
        companyId,
        companyName,
        ...(organizationId ? { organizationId } : {}),
      };
    } catch {
      return deriveBuiltinCompanyAssociation(userEmail);
    }
  }

  /**
   * Logout user
   */
  private async logoutUser(req: Request, res: Response) {
    try {
      await this.loadUnifiedStorage();

      const sessionId = req.cookies?.session_id;
      let userSession: UserOAuthSession | null = null;

      if (sessionId && this.unifiedStorage) {
        // REST call with cookie
        userSession = this.unifiedStorage.userSessions[sessionId] || null;
      }

      if (!userSession && this.unifiedStorage) {
        // IPC call without cookie - logout the single explicit active desktop session.
        userSession = OAuthStorageHelper.getExplicitCurrentSession(this.unifiedStorage);
      }

      if (userSession && this.unifiedStorage) {
        if(userSession.user.provider==='oidc'){
          const application = await currentApplicationAuthorization(this.storageManager);
          if (application?.session.sessionId === userSession.sessionId) {
            const response = await createDesktopPublicApiClient().request('/users/me/logout', {}, {
              headers: { ...createBearerAuthHeaders(application.token), Origin: application.origin },
              signal: AbortSignal.timeout(15000),
            });
            if (!response.ok && response.status !== 401) throw Error('Account session revocation unavailable');
          }
          const {container}=await import('tsyringe');
          const {RemoteAccessService}=await import('../services/remote/remote-access-service');
          await container.resolve(RemoteAccessService).prepareAccountServerChange();
        }
        // Optionally revoke the refresh token from Google
        if (userSession.user.provider === 'google' && userSession.tokens.refreshToken) {
          try {
            await fetch(
              `https://oauth2.googleapis.com/revoke?token=${userSession.tokens.refreshToken}`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/x-www-form-urlencoded',
                },
              }
            );
          } catch {
            // Failed to revoke refresh token
          }
        }

        if (sessionId) {
          this.unifiedStorage = OAuthStorageHelper.removeSession(
            this.unifiedStorage,
            userSession.sessionId
          );
        } else {
          const targetEmail = userSession.user.email;
          for (const existingSession of Object.values(this.unifiedStorage.userSessions)) {
            if (existingSession.user.email === targetEmail) {
              this.unifiedStorage = OAuthStorageHelper.removeSession(
                this.unifiedStorage,
                existingSession.sessionId
              );
            }
          }
        }

        // Persist the updated storage after logout
        await this.persistUnifiedStorage();
      }

      if (
        typeof (res as Response & { clearCookie?: (name: string) => void }).clearCookie ===
        'function'
      ) {
        (res as Response & { clearCookie: (name: string) => void }).clearCookie('session_id');
      } else {
        res.setHeader?.('Set-Cookie', 'session_id=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
      }
      res.json({ success: true, message: 'Logged out successfully' });
    } catch (error) {
      console.error('Logout error:', error);
      res.status(500).json({ error: 'Logout failed' });
    }
  }

  /**
   * Permanently delete the authenticated account via the public API.
   * Removes the local OAuth session after remote deletion succeeds.
   */
  private async deleteAccount(_req: Request, res: Response) {
    try {
      if (!this.unifiedStorage) {
        await this.loadUnifiedStorage();
      }

      if (
        !this.unifiedStorage ||
        !this.unifiedStorage.userSessions ||
        Object.keys(this.unifiedStorage.userSessions).length === 0
      ) {
        return res.status(401).json({
          error: 'Authentication required',
        });
      }

      let userSession = OAuthStorageHelper.getExplicitCurrentSession(this.unifiedStorage);
      if (!userSession) {
        return res.status(401).json({
          error: 'Authentication required',
        });
      }

      try {
        userSession = await this.refreshSessionIfNeeded(userSession);
      } catch (error) {
        console.warn('⚠️ [UserOAuth] Failed to refresh session before deletion:', error);
      }

      const accessToken = userSession?.tokens.accessToken;
      if (!accessToken) {
        return res.status(401).json({
          error: 'Authentication required',
        });
      }

      const remoteResponse = await createDesktopPublicApiClient().request(
        '/users/me/delete-account',
        { reason: 'desktop-app-request' },
        {
          headers: createBearerAuthHeaders(accessToken),
          signal: AbortSignal.timeout(90000),
        }
      );

      const rawBody = await remoteResponse.text();
      let parsedBody: any = null;
      if (rawBody) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = { message: rawBody };
        }
      }

      if (remoteResponse.ok && parsedBody?.success !== true) {
        return res.status(502).json({ error: 'Account deletion was not confirmed.' });
      }
      if (!remoteResponse.ok) {
        return res.status(remoteResponse.status).json(
          parsedBody || {
            error: 'Failed to delete account',
            message: 'The account deletion request was rejected by the server.',
          }
        );
      }

      if (this.unifiedStorage) {
        this.unifiedStorage = OAuthStorageHelper.removeSession(
          this.unifiedStorage,
          userSession.sessionId
        );
        await this.persistUnifiedStorage();
      }

      res.clearCookie('session_id');

      return res.json(parsedBody);
    } catch (error) {
      console.error('❌ [UserOAuth] Account deletion failed:', error);
      return res.status(500).json({
        error: 'Failed to delete account',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  // Legacy helper methods removed - all OAuth storage now uses unified format

  /**
   * Get access token from current OAuth session (static method for other services to use)
   */
  static async getCurrentSessionAccessToken(
    storageManager: FileStorageManager
  ): Promise<string | null> {
    try {
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (
        !unifiedStorage ||
        !unifiedStorage.userSessions ||
        Object.keys(unifiedStorage.userSessions).length === 0
      ) {
        return null;
      }

      // Get the most recent session
      const currentSession = OAuthStorageHelper.getExplicitCurrentSession(unifiedStorage);
      if (currentSession && currentSession.tokens.accessToken) {
        return currentSession.tokens.accessToken;
      }

      return null;
    } catch (error) {
      return null;
    }
  }

  /**
   * Get access token and refresh if expired (static method for other services)
   * This is the main method other services should use to get a valid access token
   */
  static async getAccessTokenAndRefreshIfExpired(
    storageManager: FileStorageManager
  ): Promise<string | null> {
    try {
      // Get unified OAuth storage
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (
        !unifiedStorage ||
        !unifiedStorage.userSessions ||
        Object.keys(unifiedStorage.userSessions).length === 0
      ) {
        return null;
      }

      // Get the most recent session
      const session = OAuthStorageHelper.getExplicitCurrentSession(unifiedStorage);
      if (!session || !session.tokens.accessToken) {
        return null;
      }

      const accessToken = session.tokens.accessToken;
      if (accessToken.startsWith('aglit-session-v1.')) {
        const application = await currentApplicationAuthorization(storageManager);
        return application?.token ?? null;
      }
      const provider = normalizePublicApiRefreshProvider(session.user.provider) || 'google';

      // Check cache first to avoid repeated Google API calls
      if (
        cachedAccessToken &&
        cachedAccessToken.token === accessToken &&
        Date.now() - cachedAccessToken.validatedAt < TOKEN_VALIDATION_CACHE_TTL_MS
      ) {
        return accessToken;
      }

      const transportBackoff = oauthValidationTransportBackoff.get(storageManager);
      if (provider === 'google' && transportBackoff?.token === accessToken &&
          transportBackoff.until > Date.now() && session.session.isActive &&
          Number.isFinite(Date.parse(session.tokens.expiresAt)) &&
          Date.parse(session.tokens.expiresAt) > Date.now()) return accessToken;

      // If provider is Google, we can validate against their public API
      if (provider === 'google') {
        // Test if the token is valid by making a quick API call to Google
        let testResponse: Awaited<ReturnType<typeof fetch>>;
        try {
          testResponse = await fetch(
            'https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=' + accessToken,
            { signal: AbortSignal.timeout(5000) }
          );
        } catch {
          // A transport outage is not a sign-out. Retain only the original
          // active token while its persisted expiry is still in the future.
          // Explicit 400/401 responses below still require a successful refresh.
          const expiresAt = Date.parse(session.tokens.expiresAt);
          if (!session.session.isActive || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
          // Sequential owner checks must not each repeat a five-second network
          // outage. Re-read the original active identity and expiry on every call.
          oauthValidationTransportBackoff.set(storageManager, { token: accessToken, until: Date.now() + 15000 });
          return accessToken;
        }

        if (testResponse.ok) {
          // Cache the validated token
          cachedAccessToken = { token: accessToken, validatedAt: Date.now() };
          return accessToken;
        } else if (testResponse.status === 400 || testResponse.status === 401) {
          // Token is invalid, try to refresh it
          const refreshedToken = await UserOAuthRouter.refreshAccessToken(storageManager);

          if (refreshedToken) {
            // Cache the refreshed token
            cachedAccessToken = { token: refreshedToken, validatedAt: Date.now() };
            return refreshedToken;
          } else {
            return null;
          }
        } else {
          // Assume token is valid if we can't determine status (e.g. API down)
          return accessToken;
        }
      } else {
        // For other providers (Apple, etc.), check local expiry time
        const expiresAt = new Date(session.tokens.expiresAt);
        // buffer 5 minutes
        const isExpired = expiresAt.getTime() - 5 * 60 * 1000 < Date.now();

        if (isExpired) {
          const refreshedToken = await UserOAuthRouter.refreshAccessToken(storageManager);
          return refreshedToken;
        }

        return accessToken;
      }
    } catch {
      return null;
    }
  }

  static async getGoogleAccessTokenForScopes(
    storageManager: FileStorageManager,
    requiredScopes: string[]
  ): Promise<
    | { ok: true; accessToken: string; scopes: string[] }
    | {
        ok: false;
        reason: 'google_oauth_required' | 'google_scope_missing';
        message: string;
        tokenScopes: string[];
      }
  > {
    const normalizedRequiredScopes = normalizeScopeList(requiredScopes);

    try {
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!unifiedStorage?.userSessions || Object.keys(unifiedStorage.userSessions).length === 0) {
        return {
          ok: false,
          reason: 'google_oauth_required',
          message: 'No active Google OAuth session found in local oauth storage.',
          tokenScopes: [],
        };
      }

      const activeGoogleEmails = new Set(
        Object.values(unifiedStorage.userSessions)
          .filter(
            session =>
              session.session.isActive &&
              normalizePublicApiRefreshProvider(session.user.provider) === 'google'
          )
          .map(session => normalizeGoogleSessionEmail(session.user.email))
          .filter(Boolean)
      );

      const googleSessions = Object.values(unifiedStorage.userSessions)
        .filter(session => {
          if (normalizePublicApiRefreshProvider(session.user.provider) !== 'google' ||
              session.tokens.accessToken.startsWith('aglit-session-v1.')) {
            return false;
          }
          if (session.session.isActive) {
            return true;
          }
          const sessionEmail = normalizeGoogleSessionEmail(session.user.email);
          return (
            activeGoogleEmails.has(sessionEmail) &&
            Boolean(session.tokens.refreshToken) &&
            hasAllScopes(session.tokens.scopes, normalizedRequiredScopes)
          );
        })
        .sort((a, b) => {
          const requiredScopeKey = getRequiredGoogleScopeKey(normalizedRequiredScopes);
          if (a.session.isActive !== b.session.isActive) {
            return a.session.isActive ? -1 : 1;
          }
          const leftExact =
            (a.tokens.scopeKey ?? buildGoogleScopeKey(a.tokens.scopes ?? [])) === requiredScopeKey;
          const rightExact =
            (b.tokens.scopeKey ?? buildGoogleScopeKey(b.tokens.scopes ?? [])) === requiredScopeKey;
          if (leftExact !== rightExact) {
            return leftExact ? -1 : 1;
          }
          return (
            new Date(b.session.lastActivity).getTime() - new Date(a.session.lastActivity).getTime()
          );
        });

      if (googleSessions.length === 0) {
        return {
          ok: false,
          reason: 'google_oauth_required',
          message: 'No active Google OAuth session found in local oauth storage.',
          tokenScopes: [],
        };
      }

      let observedTokenScopes: string[] = [];

      for (const candidateSession of googleSessions) {
        let workingSession = candidateSession;
        let accessToken = workingSession.tokens.accessToken || '';

        if (!accessToken && !workingSession.tokens.refreshToken) {
          continue;
        }

        let verified: Awaited<ReturnType<typeof verifyGoogleTokenScopes>> =
          accessToken.length > 0
            ? await verifyGoogleTokenScopes(accessToken)
            : {
                ok: false,
                status: 0,
                error: 'missing_access_token',
              };

        if (
          (!verified.ok || !hasAllScopes(verified.scopes, normalizedRequiredScopes)) &&
          workingSession.tokens.refreshToken
        ) {
          const refreshedSession = await UserOAuthRouter.refreshSpecificSessionAccessToken(
            storageManager,
            unifiedStorage,
            workingSession
          );
          if (refreshedSession?.tokens.accessToken) {
            workingSession = refreshedSession;
            accessToken = refreshedSession.tokens.accessToken;
            verified = await verifyGoogleTokenScopes(accessToken);
          }
        }

        if (!verified.ok) {
          continue;
        }

        observedTokenScopes = verified.scopes;
        if (hasAllScopes(verified.scopes, normalizedRequiredScopes)) {
          return {
            ok: true,
            accessToken,
            scopes: verified.scopes,
          };
        }
      }

      return {
        ok: false,
        reason: 'google_scope_missing',
        message: `Google token is missing required scopes: ${normalizedRequiredScopes.join(', ')}`,
        tokenScopes: observedTokenScopes,
      };
    } catch (error) {
      const detail = error instanceof Error && error.message ? `: ${error.message}` : '';
      return {
        ok: false,
        reason: 'google_oauth_required',
        message: `Failed to read Google OAuth session storage${detail}.`,
        tokenScopes: [],
      };
    }
  }

  static async getGoogleAccessTokensForScopes(
    storageManager: FileStorageManager,
    requiredScopes: string[],
    onlyEmail?: string
  ): Promise<
    | {
        ok: true;
        tokens: Array<{
          accessToken: string;
          scopes: string[];
          email: string;
          sessionId: string;
        }>;
      }
    | {
        ok: false;
        reason: 'google_oauth_required' | 'google_scope_missing';
        message: string;
        tokenScopes: string[];
      }
  > {
    const normalizedRequiredScopes = normalizeScopeList(requiredScopes);

    try {
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!unifiedStorage?.userSessions || Object.keys(unifiedStorage.userSessions).length === 0) {
        return {
          ok: false,
          reason: 'google_oauth_required',
          message: 'No Google OAuth sessions found in local oauth storage.',
          tokenScopes: [],
        };
      }

      const normalizedEmail = normalizeGoogleSessionEmail(onlyEmail);
      if (onlyEmail !== undefined && !normalizedEmail) throw Error('Mailbox address required');
      const mailboxes = await UserOAuthRouter.connectedMailboxes(storageManager, normalizedRequiredScopes, normalizedEmail);
      const candidates = Object.values(unifiedStorage.userSessions)
        .filter(session => normalizePublicApiRefreshProvider(session.user.provider) === 'google' &&
          !session.tokens.accessToken.startsWith('aglit-session-v1.'))
        .filter(session => onlyEmail === undefined ||
          Boolean(normalizedEmail) && normalizeGoogleSessionEmail(session.user.email) === normalizedEmail &&
          hasAllScopes(session.tokens.scopes, normalizedRequiredScopes))
        .filter(session => {
          if (session.session.isActive) {
            return true;
          }
          return Boolean(session.tokens.refreshToken || session.tokens.accessToken);
        })
        .sort((a, b) => {
          const requiredScopeKey = getRequiredGoogleScopeKey(normalizedRequiredScopes);
          if (a.session.isActive !== b.session.isActive) {
            return a.session.isActive ? -1 : 1;
          }
          const leftExact =
            (a.tokens.scopeKey ?? buildGoogleScopeKey(a.tokens.scopes ?? [])) === requiredScopeKey;
          const rightExact =
            (b.tokens.scopeKey ?? buildGoogleScopeKey(b.tokens.scopes ?? [])) === requiredScopeKey;
          if (leftExact !== rightExact) {
            return leftExact ? -1 : 1;
          }
          return (
            new Date(b.session.lastActivity).getTime() - new Date(a.session.lastActivity).getTime()
          );
        });

      if (candidates.length === 0 && !mailboxes.length) {
        return {
          ok: false,
          reason: 'google_oauth_required',
          message: 'No Google OAuth sessions found in local oauth storage.',
          tokenScopes: [],
        };
      }

      let workingStorage = unifiedStorage;
      let observedTokenScopes: string[] = [];
      const tokens: Array<{
        accessToken: string;
        scopes: string[];
        email: string;
        sessionId: string;
      }> = mailboxes.map(({ accessToken, scopes, email, sessionId }) => ({ accessToken, scopes, email, sessionId }));
      const seenEmails = new Set(mailboxes.map(mailbox => mailbox.email));

      for (const candidateSession of candidates) {
        const normalizedEmail = normalizeGoogleSessionEmail(candidateSession.user.email);
        if (!normalizedEmail || seenEmails.has(normalizedEmail)) {
          continue;
        }

        let workingSession = candidateSession;
        let accessToken = workingSession.tokens.accessToken || '';

        if (!accessToken && !workingSession.tokens.refreshToken) {
          continue;
        }

        let verified: Awaited<ReturnType<typeof verifyGoogleTokenScopes>> =
          accessToken.length > 0
            ? await verifyGoogleTokenScopes(accessToken)
            : {
                ok: false,
                status: 0,
                error: 'missing_access_token',
              };

        if (
          (!verified.ok || !hasAllScopes(verified.scopes, normalizedRequiredScopes)) &&
          workingSession.tokens.refreshToken
        ) {
          const refreshedSession = await UserOAuthRouter.refreshSpecificSessionAccessToken(
            storageManager,
            workingStorage,
            workingSession
          );
          if (refreshedSession?.tokens.accessToken) {
            workingSession = refreshedSession;
            workingStorage = OAuthStorageHelper.addSession(workingStorage, refreshedSession);
            accessToken = refreshedSession.tokens.accessToken;
            verified = await verifyGoogleTokenScopes(accessToken);
          }
        }

        if (!verified.ok) {
          continue;
        }

        observedTokenScopes = verified.scopes;
        if (!hasAllScopes(verified.scopes, normalizedRequiredScopes)) {
          continue;
        }

        seenEmails.add(normalizedEmail);
        tokens.push({
          accessToken,
          scopes: verified.scopes,
          email: normalizedEmail,
          sessionId: workingSession.sessionId,
        });
      }

      if (tokens.length > 0) {
        return { ok: true, tokens };
      }

      return {
        ok: false,
        reason: observedTokenScopes.length > 0 ? 'google_scope_missing' : 'google_oauth_required',
        message:
          observedTokenScopes.length > 0
            ? `Google token is missing required scopes: ${normalizedRequiredScopes.join(', ')}`
            : 'No Google OAuth session with usable Gmail access was found.',
        tokenScopes: observedTokenScopes,
      };
    } catch (error) {
      return {
        ok: false,
        reason: 'google_oauth_required',
        message: 'Google account storage could not be read.',
        tokenScopes: [],
      };
    }
  }

  /**
   * Refresh access token using refresh token (static method for other services)
   */
  static async refreshAccessToken(storageManager: FileStorageManager): Promise<string | null> {
    // Load unified storage to find a refresh token
    try {
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );

      if (!unifiedStorage || !unifiedStorage.userSessions) {
        return null;
      }

      const sessionToRefresh = OAuthStorageHelper.getExplicitCurrentSession(unifiedStorage);
      if (!sessionToRefresh?.tokens.refreshToken) {
        return null;
      }

      const refreshToken = sessionToRefresh.tokens.refreshToken;
      const provider = normalizePublicApiRefreshProvider(sessionToRefresh.user.provider);

      try {
        let newAccessToken: string | undefined;
        let nextRefreshToken: string | undefined;
        let expiresIn = 3600;
        let scopes = normalizeScopeList(undefined, sessionToRefresh.tokens.scopes);

        const refreshResponse = await createDesktopPublicApiClient().request(
          '/users/refresh-token',
          {
            refreshToken,
            userEmail: sessionToRefresh.user.email,
            provider,
            oauthClientId:
              provider === 'google'
                ? UserOAuthRouter.resolveGoogleOAuthClientConfig(scopes).clientId
                : undefined,
            oauthCredentialSource:
              provider === 'google'
                ? UserOAuthRouter.resolveGoogleOAuthClientConfig(scopes).credentialSource
                : undefined,
          },
          {
            signal: createAbortTimeoutSignal(10000), // 10 second timeout
            headers: accountSessionRefreshHeaders(sessionToRefresh),
          }
        );

        let renewal: PublicRefreshResponse | null = null;
        if (refreshResponse.ok) {
          const tokenData = (await refreshResponse.json()) as PublicRefreshResponse;
          renewal = tokenData;
          newAccessToken = tokenData.accessToken || tokenData.access_token;
          nextRefreshToken = tokenData.refreshToken || sessionToRefresh.tokens.refreshToken;
          expiresIn = tokenData.expires_in || tokenData.expiresIn || 3600;
          scopes = normalizeScopeList(tokenData.scopes, sessionToRefresh.tokens.scopes);
        }

        if (!newAccessToken) {
          if (!refreshResponse.ok) {
            const responseBody = await refreshResponse.text().catch(() => '');
            if (isPermanentRefreshAuthFailure(refreshResponse.status, responseBody)) {
              const updatedStorage = OAuthStorageHelper.addSession(
                unifiedStorage,
                sessionAfterPermanentRefreshFailure(sessionToRefresh, responseBody)
              );
              await storageManager.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', updatedStorage);
            }
          }
          return null;
        }

        const updatedSession: UserOAuthSession = {
          ...sessionToRefresh,
          tokens: {
            ...sessionToRefresh.tokens,
            accessToken: newAccessToken,
            refreshToken: nextRefreshToken,
            expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
            scopes,
            scopeKey: buildGoogleScopeKey(scopes),
          },
          session: {
            ...sessionToRefresh.session,
            lastActivity: new Date().toISOString(),
          },
        };
        if (renewal) Object.assign(updatedSession, applyAccountSessionRenewal(updatedSession, renewal));

        const updatedStorage = OAuthStorageHelper.addSession(unifiedStorage, updatedSession);
        await storageManager.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', updatedStorage);

        return newAccessToken;
      } catch {
        return null;
      }
    } catch {
      return null;
    }
  }

  private static async refreshSpecificSessionAccessToken(
    storageManager: FileStorageManager,
    unifiedStorage: UnifiedOAuthStorage,
    sessionToRefresh: UserOAuthSession
  ): Promise<UserOAuthSession | null> {
    const refreshToken = sessionToRefresh.tokens.refreshToken;
    if (!refreshToken) {
      return null;
    }

    const provider = normalizePublicApiRefreshProvider(sessionToRefresh.user.provider);
    if (provider !== 'google') {
      return null;
    }

    let newAccessToken: string | undefined;
    let nextRefreshToken: string | undefined;
    let expiresIn = 3600;
    let scopes = normalizeScopeList(undefined, sessionToRefresh.tokens.scopes);

    const refreshResponse = await createDesktopPublicApiClient().request(
      '/users/refresh-token',
      {
        refreshToken,
        userEmail: sessionToRefresh.user.email,
        provider,
        oauthClientId: UserOAuthRouter.resolveGoogleOAuthClientConfig(scopes).clientId,
        oauthCredentialSource:
          UserOAuthRouter.resolveGoogleOAuthClientConfig(scopes).credentialSource,
      },
      {
        signal: createAbortTimeoutSignal(10000),
        headers: accountSessionRefreshHeaders(sessionToRefresh),
      }
    );

    let renewal: PublicRefreshResponse | null = null;
    if (refreshResponse.ok) {
      const tokenData = (await refreshResponse.json()) as PublicRefreshResponse;
      renewal = tokenData;
      newAccessToken = tokenData.accessToken || tokenData.access_token;
      nextRefreshToken = tokenData.refreshToken || sessionToRefresh.tokens.refreshToken;
      expiresIn = tokenData.expires_in || tokenData.expiresIn || 3600;
      scopes = normalizeScopeList(tokenData.scopes, sessionToRefresh.tokens.scopes);
    }

    if (!newAccessToken) {
      if (!refreshResponse.ok) {
        const responseBody = await refreshResponse.text().catch(() => '');
        if (isPermanentRefreshAuthFailure(refreshResponse.status, responseBody)) {
          const updatedStorage = OAuthStorageHelper.addSession(
            unifiedStorage,
            sessionAfterPermanentRefreshFailure(sessionToRefresh, responseBody)
          );
          await storageManager.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', updatedStorage);
        }
      }
      return null;
    }

    const updatedSession: UserOAuthSession = {
      ...sessionToRefresh,
      tokens: {
        ...sessionToRefresh.tokens,
        accessToken: newAccessToken,
        refreshToken: nextRefreshToken,
        expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
        scopes,
        scopeKey: buildGoogleScopeKey(scopes),
      },
      session: {
        ...sessionToRefresh.session,
        lastActivity: new Date().toISOString(),
      },
    };
    if (renewal) Object.assign(updatedSession, applyAccountSessionRenewal(updatedSession, renewal));

    const updatedStorage = OAuthStorageHelper.addSession(unifiedStorage, updatedSession);
    await storageManager.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', updatedStorage);
    return updatedSession;
  }

  /**
   * Hosted Google sign-ins hold a 24h signed account session. While it is still valid and
   * within the renewal window, present it on the Google token refresh so the public API can
   * rotate it (identity-bound, sliding expiry). An expired session is never presented.
   */
  private static publicApiSessionRenewalHeaders(
    session: UserOAuthSession
  ): Record<string, string> | undefined {
    const sessionId = session.publicApiSession?.sessionId?.trim();
    const expiresAt = Date.parse(session.session.expiresAt);
    const remaining = expiresAt - Date.now();
    if (
      !sessionId ||
      session.user.provider !== 'google' ||
      !session.session.isActive ||
      session.tokens.accessToken.startsWith('aglit-session-v1.') ||
      !Number.isFinite(expiresAt) ||
      remaining <= 0 ||
      remaining > PUBLIC_API_SESSION_RENEWAL_WINDOW_MS ||
      (session.publicApiSession?.origin &&
        session.publicApiSession.origin !== new URL(getPublicApiBaseUrl()).origin)
    ) {
      return undefined;
    }
    return { 'x-aglit-public-chat-session': sessionId };
  }

  private static renewals = new Map<string, { running?: Promise<void>; attemptedAt: number }>();

  /** Renew the explicit current Google account session when it enters the renewal window. */
  static async renewPublicApiSessionIfDue(storageManager: FileStorageManager): Promise<void> {
    const key = storageManager.userDataPath;
    const state = UserOAuthRouter.renewals.get(key) ?? { attemptedAt: 0 };
    UserOAuthRouter.renewals.set(key, state);
    if (state.running || Date.now() - state.attemptedAt < 30 * 60 * 1000) return state.running;
    state.running = (async () => {
      const unifiedStorage = await storageManager.get<UnifiedOAuthStorage>(
        OAuthStorageHelper.STORAGE_KEY,
        'sessions'
      );
      const session = unifiedStorage && OAuthStorageHelper.getExplicitCurrentSession(unifiedStorage);
      if (!unifiedStorage || !session?.tokens.refreshToken ||
          !UserOAuthRouter.publicApiSessionRenewalHeaders(session)) return;
      state.attemptedAt = Date.now();
      const renewed = await UserOAuthRouter.refreshSpecificSessionAccessToken(
        storageManager, unifiedStorage, session
      );
      console.log('[UserOAuth] Account session renewal', {
        renewed: Boolean(renewed && renewed.session.expiresAt !== session.session.expiresAt),
        expiresAt: renewed?.session.expiresAt ?? session.session.expiresAt,
      });
    })().catch(error => {
      console.warn('[UserOAuth] Account session renewal failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    }).finally(() => { state.running = undefined; });
    return state.running;
  }
}

interface UserOAuthRouterDependencies {
  storageManager: FileStorageManager;
}

/**
 * Create and configure the OAuth router
 */
export function createUserOAuthRouter(
  deps: UserOAuthRouterDependencies,
  config?: BaseRouterConfig
) {
  const { storageManager } = deps;
  const routePrefix = typeof config?.prefix === 'string' ? config.prefix : 'oauth';

  const baseRouter = new BaseRouter({
    ...config,
    prefix: routePrefix,
    mode: 'both', // Support both REST (for callbacks) and IPC (for frontend calls)
  });

  // Create a single router instance to avoid recreating with each request
  const userOAuthRouter = new UserOAuthRouter(storageManager);

  baseRouter.registerRoutes([
    // Protected native account bootstrap for the CLI and local SDK. This is the
    // same controller used by the owned Electron frame and approved agent tool.
    {
      path: '/account-server', method: 'POST',
      handler: async (req: Request, res: Response) => {
        requireLocalSdkHttpAuthorization(req,res,async error=>{
          if(error){res.status(401).json({error:'local_sdk_unauthorized'});return;}
          try{
            if(Object.keys(req.query).length||!req.body||typeof req.body!=='object'||Array.isArray(req.body)||req.body.open_browser!==undefined&&typeof req.body.open_browser!=='boolean')throw Error('Invalid bootstrap input');
            const {open_browser,...action}=req.body;
            res.json(await accountServerController(storageManager).run(action,{openBrowser:open_browser}));
          }
          catch{if(!res.headersSent)res.status(400).json({error:'Account server setup could not be completed.'});}
        });
      },
    },
    // Google OAuth routes
    {
      path: '/google/auth-url',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getGoogleAuthUrl'](req, res);
      },
    },
    {
      path: '/google/mailbox-status',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getGoogleMailboxStatus'](req, res);
      },
    },
    {
      path: '/google/workspace-token',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getGoogleWorkspaceToken'](req, res);
      },
    },
    {
      path: '/google/callback',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['handleGoogleCallback'](req, res);
      },
    },
    // Facebook OAuth routes
    {
      path: '/facebook/auth-url',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getFacebookAuthUrl'](req, res);
      },
    },
    {
      path: '/facebook/callback',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['handleFacebookCallback'](req, res);
      },
    },
    // Microsoft OAuth routes
    {
      path: '/microsoft/auth-url',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getMicrosoftAuthUrl'](req, res);
      },
    },
    {
      path: '/microsoft/callback',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['handleMicrosoftCallback'](req, res);
      },
    },
    // X OAuth routes
    {
      path: '/x/auth-url',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getXAuthUrl'](req, res);
      },
    },
    {
      path: '/x/callback',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['handleXCallback'](req, res);
      },
    },
    // Apple OAuth routes
    {
      path: '/apple/auth-url',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getAppleAuthUrl'](req, res);
      },
    },
    {
      path: '/apple/poll',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['pollAppleAuth'](req, res);
      },
    },
    {
      path: '/apple/callback',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['handleAppleCallback'](req, res);
      },
    },
    // Common routes
    {
      path: '/user',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getCurrentUser'](req, res);
      },
    },
    {
      path: '/users/me',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getCurrentUser'](req, res);
      },
    },
    {
      path: '/logout',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['logoutUser'](req, res);
      },
    },
    {
      path: '/delete-account',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['deleteAccount'](req, res);
      },
    },
    {
      path: '/company/overview',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getCompanyOverview'](req, res);
      },
    },
    {
      path: '/company/roles',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getCompanyRoles'](req, res);
      },
    },
    {
      path: '/companies/me/roles',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getCompanyRoles'](req, res);
      },
    },
    {
      path: '/users/refresh-token',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        const provider = typeof req.body?.provider === 'string' ? req.body.provider.trim() : '';

        if (provider !== 'google') {
          return res.status(501).json({
            error: 'Local desktop-only token refresh currently supports Google sessions only',
          });
        }

        return res.status(501).json({
          error: 'Google token refresh must be performed by the public API',
        });
      },
    },
    {
      path: '/team-invitations',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        if (!isDesktopRendererRequest(req)) {
          return res.status(403).json({ error: 'Original Desktop renderer required' });
        }
        try {
          const result = await userOAuthRouter['requestAuthenticatedPublicApi'](
            '/companies/me/team-invitations',
            {}
          );
          return res.status(result.status).json(result.payload);
        } catch {
          return res.status(502).json({ error: 'Team invitations could not be loaded' });
        }
      },
    },
    {
      path: '/users/me/devices',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getRemoteDevices'](req, res);
      },
    },
    {
      path: '/users/me/devices',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['registerRemoteDevice'](req, res);
      },
    },
    {
      path: '/users/me/push/diagnostic',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['createPushDiagnostic'](req, res);
      },
    },
    {
      path: '/users/me/push/devices',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['registerPushDevice'](req, res);
      },
    },
    {
      path: '/company/join-requests',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['submitJoinRequest'](req, res);
      },
    },
    {
      path: '/company/join-requests/pending',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getPendingJoinApprovals'](req, res);
      },
    },
    {
      path: '/company/join-requests/:requestId/approve',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['approveJoinRequest'](req, res);
      },
    },
    {
      path: '/company/join-requests/:requestId/reject',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['rejectJoinRequest'](req, res);
      },
    },
    {
      path: '/spoof/status',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getSpoofStatus'](req, res);
      },
    },
    {
      path: '/spoof/start',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['startSpoof'](req, res);
      },
    },
    {
      path: '/spoof/stop',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['stopSpoof'](req, res);
      },
    },
  ]);

  // Unified storage is handled internally by the router

  return baseRouter.getRouter();
}
