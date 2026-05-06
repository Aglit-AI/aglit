/**
 * User OAuth Router - OAuth authentication for user management.
 */

import { SuccessTemplates } from '@aglit-ai/types';
import type { PublicApiRouteInput } from '@aglit-ai/public-api-client';
import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import { Request, Response } from 'express';
import * as path from 'path';
import { inject, injectable } from 'tsyringe';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { ChatHistoryService } from '../services/chat/chat-history-service';
import {
  OAuthStorageHelper,
  UnifiedOAuthStorage,
  UserOAuthSession,
} from '../services/core/oauth-storage-schema';
import {
  createBearerAuthHeaders,
  createDesktopPublicApiClient,
  normalizePublicApiRefreshProvider,
} from '../utils/public-api-client';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { getInternalAdminEmail, isInternalAdminEmail } from '../utils/internal-admin';
import { normalizePreviewFramePathForRemote } from './remote-preview-frame-path';

// Cache for validated access tokens to avoid repeated Google API calls
// TTL: 60 seconds (tokens are validated once per minute max)
const TOKEN_VALIDATION_CACHE_TTL_MS = 60_000;
let cachedAccessToken: { token: string; validatedAt: number } | null = null;

// Apple OAuth configuration
const APPLE_CLIENT_ID = process.env.APPLE_CLIENT_ID || 'ai.aglit.signin'; // Services ID from Apple Developer Portal
const APPLE_OAUTH_REDIRECT_URI = 'https://app.aglit.ai/auth/apple/callback';
const FACEBOOK_OAUTH_REDIRECT_URI =
  process.env.AGLIT_FACEBOOK_OAUTH_REDIRECT_URI || 'https://app.aglit.ai/oauth/callback';
const FACEBOOK_DESKTOP_STATE_MARKER = '::facebook-desktop::';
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
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.send',
];
const GOOGLE_WORKSPACE_SCOPES = [...GOOGLE_LOGIN_SCOPES, ...GOOGLE_ADDITIONAL_TOOL_SCOPES];
const GOOGLE_MONITORED_MAILBOX_SCOPES = [
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.send',
];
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
  return requiredScopes.every(scope => granted.has(scope));
};

const verifyGoogleTokenScopes = async (
  accessToken: string
): Promise<{ ok: true; scopes: string[] } | { ok: false; status: number; error: string }> => {
  try {
    const response = await fetch(
      `https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${encodeURIComponent(accessToken)}`,
      {
        signal: AbortSignal.timeout(10_000),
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

const createPkcePair = (): { verifier: string; challenge: string } => {
  const verifier = toBase64Url(randomBytes(32));
  const challenge = toBase64Url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
};

interface OAuthRequestSession {
  state: string;
  redirectUrl?: string;
  createdAt: Date;
  provider?: 'google' | 'facebook' | 'x' | 'microsoft';
  requestedScopes?: string[];
  codeVerifier?: string;
  oauthTokenSecret?: string;
}

interface StoredOAuthRequestSession {
  state: string;
  redirectUrl?: string;
  createdAt: string;
  provider?: 'google' | 'facebook' | 'x' | 'microsoft';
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

type LocalGoogleExchangeResult = {
  user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
  };
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  scopes: string[];
};

type LocalGoogleRefreshResult = {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
  scopes: string[];
};

const BUILTIN_COMPANY_DOMAIN = 'aglit.ai';
const BUILTIN_COMPANY_NAME = 'Aglit AI, Inc.';
const getDefaultDesktopAppScheme = (): string =>
  process.env.AGLIT_APP_SCHEME ||
  (process.env.NODE_ENV === 'development' ? 'aglit-ai-dev' : 'aglit-ai');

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

const buildFacebookDesktopOAuthState = (): string => {
  const nonce = Math.random().toString(36).substring(7);
  const port = process.env.SERVER_PORT || '49117';
  return `${nonce}${FACEBOOK_DESKTOP_STATE_MARKER}${getDefaultDesktopAppScheme()}::${port}`;
};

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

  /**
   * Get the redirect URI dynamically based on SERVER_PORT.
   * This is critical for bundled apps where the port may differ from dev (49117).
   */
  public static get DEFAULT_REDIRECT_URI(): string {
    const port = process.env.SERVER_PORT || '49117';
    return `http://localhost:${port}/oauth/google/callback`;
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

  private static getGoogleClientSecret(): string {
    const envFallback = this.getGoogleOAuthEnvFallback();
    return (
      process.env.GOOGLE_WEB_CLIENT_SECRET ||
      process.env.GOOGLE_CLIENT_SECRET ||
      envFallback.GOOGLE_WEB_CLIENT_SECRET ||
      envFallback.GOOGLE_CLIENT_SECRET ||
      ''
    );
  }
  private static readonly FACEBOOK_APP_ID =
    process.env.AGLIT_FACEBOOK_LOGIN_APP_ID ||
    process.env.FACEBOOK_LOGIN_APP_ID ||
    process.env.AGLIT_FACEBOOK_APP_ID ||
    process.env.FACEBOOK_APP_ID ||
    process.env.META_APP_ID ||
    '';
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

  private async getLocalDevRemoteDevice(): Promise<{
    deviceId: string;
    deviceName: string;
    tunnelUrl: string;
  } | null> {
    try {
      const { container } = await import('tsyringe');
      const remoteAccessService = container.resolve<any>('RemoteAccessService');
      const systemSettingsService = container.resolve<any>('SystemSettingsService');
      const status = await remoteAccessService?.getUserRemoteAccessInfo?.();
      const tunnelUrl = typeof status?.tunnelUrl === 'string' ? status.tunnelUrl.trim() : '';
      if (!status?.enabled || !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(tunnelUrl)) {
        return null;
      }

      const storedDeviceId =
        (await systemSettingsService
          ?.getSetting?.('remoteAccessDeviceId')
          ?.then((value: unknown) => (typeof value === 'string' ? value.trim() : ''))
          ?.catch?.(() => '')) || '';
      const storedDeviceName =
        (await systemSettingsService
          ?.getSetting?.('remoteAccessDeviceName')
          ?.then((value: unknown) => (typeof value === 'string' ? value.trim() : ''))
          ?.catch?.(() => '')) || '';
      const { getDeviceInfo } = await import('../services/remote/remote-access-service');
      const detectedDeviceName = getDeviceInfo(storedDeviceName || null).deviceName;
      if (!storedDeviceId) {
        return null;
      }

      return {
        deviceId: storedDeviceId,
        deviceName: storedDeviceName || detectedDeviceName || 'This Mac',
        tunnelUrl,
      };
    } catch {
      return null;
    }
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

  private async buildLocalDevRemoteAgentsPayload(userEmail: string) {
    const { container } = await import('tsyringe');
    const agentManagementService = container.resolve<any>('AgentManagementService');
    const agents = await agentManagementService.getAllAgents();
    return {
      success: true,
      agents: agents.map((agent: any) => ({
        id: agent.id,
        name: agent.name,
        shortDescription: agent.shortDescription,
        description: agent.description,
        picture: agent.picture,
        tags: agent.tags,
        examplePhrases: agent.examplePhrases,
        version: agent.version,
      })),
      totalCount: agents.length,
      userEmail,
    };
  }

  private async buildLocalDevRemoteChatsPayload(
    req: Request,
    userEmail: string
  ): Promise<Record<string, unknown>> {
    const { container } = await import('tsyringe');
    const sessionsService = container.resolve(ChatHistoryService);
    const query = {
      agentId: typeof req.query.agentId === 'string' ? req.query.agentId : undefined,
      limit: req.query.limit ? parseInt(req.query.limit as string, 10) : 20,
      sortBy: (req.query.sortBy as any) || 'lastActivity',
      sortOrder: (req.query.sortOrder as any) || 'desc',
      includeMessages: false,
      includeToolExecutions: false,
    };

    const result = await sessionsService.getRecentConversations(query);
    const conversations = (result.conversations || []).map((conversation: any) => {
      const sessionContext =
        typeof conversation.sessionContext === 'object' && conversation.sessionContext !== null
          ? ({ ...(conversation.sessionContext as Record<string, unknown>) } as Record<
              string,
              unknown
            >)
          : undefined;
      const rawRecentPreviewFramePath =
        typeof sessionContext?.recentPreviewFramePath === 'string' &&
        sessionContext.recentPreviewFramePath.trim().length > 0
          ? sessionContext.recentPreviewFramePath.trim()
          : undefined;
      if (sessionContext && rawRecentPreviewFramePath) {
        sessionContext.recentPreviewFramePath = normalizePreviewFramePathForRemote(
          rawRecentPreviewFramePath,
          String(conversation.agentId ?? ''),
          String(conversation.id ?? '')
        );
      }
      return sessionContext ? { ...conversation, sessionContext } : conversation;
    });

    return {
      success: true,
      conversations,
      totalCount: result.totalCount,
      lastScanTime: result.lastScanTime,
      userEmail,
    };
  }

  /**
   * Generate Google OAuth authorization URL.
   * Created lazily to ensure SERVER_PORT is set correctly (especially in bundled apps).
   */
  private buildGoogleOAuthUrl(state: string, scopes: string[] = GOOGLE_WORKSPACE_SCOPES): string {
    const redirectUri = UserOAuthRouter.DEFAULT_REDIRECT_URI;

    const params = new URLSearchParams({
      client_id: UserOAuthRouter.getGoogleClientId(),
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: normalizeScopeList(scopes, GOOGLE_WORKSPACE_SCOPES).join(' '),
      state,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
    });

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

  private resolveRequestedGoogleScopes(rawScopes: unknown): string[] {
    const parts = Array.isArray(rawScopes)
      ? rawScopes.flatMap(value =>
          typeof value === 'string' ? value.split(/[,\s]+/).map(entry => entry.trim()) : []
        )
      : typeof rawScopes === 'string'
        ? rawScopes.split(/[,\s]+/).map(value => value.trim())
        : [];

    if (parts.length === 0) {
      return GOOGLE_WORKSPACE_SCOPES;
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

    return normalizeScopeList(resolved, GOOGLE_WORKSPACE_SCOPES);
  }

  private getMostRecentGoogleSession(storage: UnifiedOAuthStorage): UserOAuthSession | null {
    return (
      Object.values(storage.userSessions)
        .filter(
          session =>
            session.session.isActive &&
            normalizePublicApiRefreshProvider(session.user.provider) === 'google'
        )
        .sort(
          (a, b) =>
            new Date(b.session.lastActivity).getTime() - new Date(a.session.lastActivity).getTime()
        )[0] || null
    );
  }

  private async ensureUnifiedStorageLoaded(): Promise<void> {
    if (!this.unifiedStorage) {
      await this.loadUnifiedStorage();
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
      sessionId?: string;
      csrfToken?: string;
    };
  }): UserOAuthSession {
    const sessionId = Math.random().toString(36).substring(7);
    const now = new Date();
    const sessionExpiry = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const tokenExpiresIn =
      typeof params.expiresIn === 'number' && params.expiresIn > 0 ? params.expiresIn : 3600;
    const tokenExpiry = new Date(now.getTime() + tokenExpiresIn * 1000);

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
        scopes: normalizeScopeList(
          params.scopes,
          params.requestedScopes ?? GOOGLE_WORKSPACE_SCOPES
        ),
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

  private async exchangeGoogleCodeLocally(
    authorizationCode: string
  ): Promise<LocalGoogleExchangeResult> {
    const googleClientId = UserOAuthRouter.getGoogleClientId();
    const googleClientSecret = UserOAuthRouter.getGoogleClientSecret();
    if (!googleClientSecret) {
      throw new Error('Google OAuth client secret is not configured locally');
    }

    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        code: authorizationCode,
        client_id: googleClientId,
        client_secret: googleClientSecret,
        redirect_uri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!tokenResponse.ok) {
      const errorText = await tokenResponse.text();
      throw new Error(`Google token exchange failed (${tokenResponse.status}): ${errorText}`);
    }

    const tokenData = (await tokenResponse.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };

    const accessToken = tokenData.access_token?.trim();
    if (!accessToken) {
      throw new Error('Google token exchange returned no access token');
    }

    const userInfoResponse = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!userInfoResponse.ok) {
      const errorText = await userInfoResponse.text();
      throw new Error(`Google userinfo failed (${userInfoResponse.status}): ${errorText}`);
    }

    const userInfo = (await userInfoResponse.json()) as {
      id?: string;
      sub?: string;
      email?: string;
      given_name?: string;
      family_name?: string;
      name?: string;
    };

    const providerId = (userInfo.id || userInfo.sub || '').trim();
    const email = (userInfo.email || '').trim();
    if (!providerId || !email) {
      throw new Error('Google userinfo response missing id or email');
    }

    const fullNameParts = (userInfo.name || '').trim().split(/\s+/).filter(Boolean);
    const firstName = (userInfo.given_name || fullNameParts[0] || '').trim();
    const lastName = (userInfo.family_name || fullNameParts.slice(1).join(' ') || '').trim();
    const scopes = String(tokenData.scope || '')
      .split(/\s+/)
      .map(scope => scope.trim())
      .filter(Boolean);

    return {
      user: {
        id: providerId,
        email,
        firstName,
        lastName,
      },
      accessToken,
      refreshToken: tokenData.refresh_token,
      expiresIn: tokenData.expires_in,
      scopes,
    };
  }

  private static async refreshGoogleAccessTokenLocally(
    refreshToken: string,
    fallbackScopes: string[] = GOOGLE_WORKSPACE_SCOPES
  ): Promise<LocalGoogleRefreshResult | null> {
    const googleClientId = UserOAuthRouter.getGoogleClientId();
    const googleClientSecret = UserOAuthRouter.getGoogleClientSecret();
    if (!refreshToken.trim() || !googleClientSecret) {
      return null;
    }

    try {
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          refresh_token: refreshToken,
          client_id: googleClientId,
          client_secret: googleClientSecret,
          grant_type: 'refresh_token',
        }),
        signal: AbortSignal.timeout(10000),
      });

      if (!tokenResponse.ok) {
        return null;
      }

      const tokenData = (await tokenResponse.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
      };

      const accessToken = tokenData.access_token?.trim();
      if (!accessToken) {
        return null;
      }

      return {
        accessToken,
        refreshToken: tokenData.refresh_token?.trim() || undefined,
        expiresIn: tokenData.expires_in ?? 3600,
        scopes: normalizeScopeList(tokenData.scope?.split(/\s+/) ?? [], fallbackScopes),
      };
    } catch {
      return null;
    }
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
      this.unifiedStorage = OAuthStorageHelper.createEmptyStorage();
      await this.persistUnifiedStorage();
    }
  }

  /**
   * Persist unified OAuth storage to disk
   */
  private async persistUnifiedStorage() {
    if (!this.unifiedStorage) return;

    try {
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
    };
    await this.saveRequestSessionsToStorage(stored);
  }

  private async getOAuthRequestSession(state: string): Promise<OAuthRequestSession | null> {
    const existing = UserOAuthRouter.sessions.get(state);
    if (existing) {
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
    };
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
    return createBearerAuthHeaders(session.tokens.accessToken);
  }

  /**
   * Check if session needs refresh (within 5 minutes of expiry)
   */
  private async refreshSessionIfNeeded(session: UserOAuthSession): Promise<UserOAuthSession> {
    const now = new Date();
    const fiveMinutesFromNow = new Date(now.getTime() + 5 * 60 * 1000);
    const tokenExpiry = new Date(session.tokens.expiresAt);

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
          },
          {
            signal: controller.signal,
          }
        );

        clearTimeout(timeoutId);

        if (refreshResponse.ok) {
          const tokenData = await refreshResponse.json();

          // Validate the response contains required fields
          if (!tokenData.accessToken) {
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
            },
            session: {
              ...session.session,
              lastActivity: now.toISOString(),
            },
          };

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

          // Keep local session data on refresh failures. We have seen transient backend/provider
          // failures return 401 even when user session data is still valid, and auto-deleting the
          // session forces an unnecessary logout.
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
      const state = Math.random().toString(36).substring(7);
      const redirectUrl = req.query.redirect as string;
      const requestedScopes = this.resolveRequestedGoogleScopes(req.query.scopes);

      // Store session for callback validation
      const session: OAuthRequestSession = {
        state,
        redirectUrl,
        createdAt: new Date(),
        requestedScopes,
      };
      await this.storeOAuthRequestSession(session);

      // Clean up old sessions (> 2 hours in development, 1 hour in production)
      const maxAgeMs = process.env.NODE_ENV === 'development' ? 2 * 60 * 60 * 1000 : 60 * 60 * 1000;
      await this.pruneOAuthRequestSessions(maxAgeMs);

      // Generate OAuth URL locally (only needs client ID, not secret)
      const authUrl = this.buildGoogleOAuthUrl(state, requestedScopes);

      res.json({ authUrl, scopes: requestedScopes });
    } catch (error) {
      console.error('Failed to generate auth URL:', error);
      res.status(500).json({ error: 'Failed to generate authorization URL' });
    }
  }

  private async getGoogleMailboxStatus(req: Request, res: Response) {
    try {
      await this.ensureUnifiedStorageLoaded();
      const requiredScopes = this.resolveRequestedGoogleScopes(
        req.query.scopes ?? GOOGLE_MONITORED_MAILBOX_SCOPES
      );
      const session = this.unifiedStorage
        ? this.getMostRecentGoogleSession(this.unifiedStorage)
        : null;

      if (!session) {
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
  private async handleGoogleCallback(req: Request, res: Response) {
    try {
      const { code, state } = req.query;

      if (!code || !state) {
        return res.status(400).json({ error: 'Missing authorization code or state' });
      }

      // Verify state
      const session = await this.getOAuthRequestSession(state as string);

      if (!session) {
        return res.status(400).json({
          error: 'Invalid or expired state',
          message:
            'OAuth session has expired or is invalid. Please start the sign-in process again.',
          suggestion:
            'This usually happens when the authorization link is too old or the server was restarted.',
        });
      }

      // Use Cloudflare worker first; if unreachable, fall back to local Google exchange.
      const requestPayload = {
        provider: 'google',
        authorizationCode: code as string,
        redirectUri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
      };

      let userSession: UserOAuthSession | null = null;
      let workerErrorMessage = '';

      try {
        const workerResponse = await createDesktopPublicApiClient().request(
          '/users/create-with-oauth',
          requestPayload as PublicApiRouteInput<'/users/create-with-oauth'>,
          {
            signal: AbortSignal.timeout(10000),
          }
        );

        if (!workerResponse.ok) {
          const errorText = await workerResponse.text();
          throw new Error(`Worker responded with ${workerResponse.status}: ${errorText}`);
        }

        const workerData = await workerResponse.json();
        const user = workerData.user;
        if (!user) {
          throw new Error('No user data returned from Cloudflare Worker');
        }

        userSession = this.createGoogleUserSession({
          user: {
            id: user.id,
            userId: user.userId,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
          },
          accessToken: workerData.accessToken || '',
          refreshToken: workerData.refreshToken,
          expiresIn: workerData.expiresIn,
          scopes: workerData.scopes,
          requestedScopes: session.requestedScopes,
          publicApiSession: {
            sessionId: workerData.sessionId,
            csrfToken: workerData.csrfToken,
          },
        });
      } catch (workerError) {
        workerErrorMessage =
          workerError instanceof Error ? workerError.message : String(workerError);
        console.warn('⚠️ [UserOAuth] Worker Google OAuth exchange failed, trying local fallback', {
          message: workerErrorMessage,
        });
      }

      if (!userSession) {
        try {
          const localExchange = await this.exchangeGoogleCodeLocally(code as string);
          userSession = this.createGoogleUserSession({
            user: {
              id: localExchange.user.id,
              email: localExchange.user.email,
              firstName: localExchange.user.firstName,
              lastName: localExchange.user.lastName,
            },
            accessToken: localExchange.accessToken,
            refreshToken: localExchange.refreshToken,
            expiresIn: localExchange.expiresIn,
            scopes: localExchange.scopes,
            requestedScopes: session.requestedScopes,
          });
        } catch (localError) {
          const localErrorMessage =
            localError instanceof Error ? localError.message : String(localError);
          const errorStack = localError instanceof Error ? localError.stack : undefined;
          const details = workerErrorMessage
            ? `worker: ${workerErrorMessage}; local: ${localErrorMessage}`
            : localErrorMessage;
          console.error('❌ [UserOAuth] OAuth callback error:', {
            message: details,
            stack: errorStack,
            redirectUri: UserOAuthRouter.DEFAULT_REDIRECT_URI,
            serverPort: process.env.SERVER_PORT,
          });
          return res.status(500).json({
            error: 'Authentication failed',
            message: 'Failed to complete OAuth authentication',
            details,
          });
        }
      }

      await this.ensureUnifiedStorageLoaded();
      if (!this.unifiedStorage) {
        return res.status(500).json({
          error: 'Authentication failed',
          message: 'Failed to initialize OAuth session storage',
        });
      }

      this.unifiedStorage = OAuthStorageHelper.addSession(this.unifiedStorage, userSession);
      await this.persistUnifiedStorage();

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
      const state = buildFacebookDesktopOAuthState();
      const redirectUrl = req.query.redirect as string;

      const session: OAuthRequestSession = {
        state,
        redirectUrl,
        createdAt: new Date(),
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
      const { code, state } = req.query;

      if (!code || !state) {
        return res.status(400).json({ error: 'Missing authorization code or state' });
      }

      const session = await this.getOAuthRequestSession(state as string);
      if (!session) {
        return res.status(400).json({
          error: 'Invalid or expired state',
          message:
            'OAuth session has expired or is invalid. Please start the sign-in process again.',
        });
      }

      const requestPayload = {
        provider: 'facebook',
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

      const workerData = await workerResponse.json();
      const user = workerData.user;
      if (!user) {
        throw new Error('No user data returned from Cloudflare Worker');
      }

      const sessionId = Math.random().toString(36).substring(7);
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
          accessToken: workerData.accessToken || '',
          refreshToken: workerData.refreshToken,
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
          expiresAt: sessionExpiry.toISOString(),
          isActive: true,
        },
      };

      if (this.unifiedStorage) {
        this.unifiedStorage = OAuthStorageHelper.addSession(this.unifiedStorage, userSession);
        await this.persistUnifiedStorage();
      }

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
          const workerData = await workerResponse.json();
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

      const state = Math.random().toString(36).substring(7);
      const redirectUrl = req.query.redirect as string;
      const pkcePair = createPkcePair();

      const session: OAuthRequestSession = {
        state,
        redirectUrl,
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
      if (!session) {
        return res.status(400).json({
          error: 'Invalid or expired state',
          message:
            'OAuth session has expired or is invalid. Please start the sign-in process again.',
        });
      }

      const workerResponse = await createDesktopPublicApiClient().request(
        '/users/create-with-oauth',
        {
          provider: 'microsoft',
          authorizationCode: code as string,
          redirectUri: UserOAuthRouter.MICROSOFT_REDIRECT_URI,
          codeVerifier: session.codeVerifier,
        }
      );

      if (!workerResponse.ok) {
        const errorText = await workerResponse.text();
        throw new Error(`Worker responded with ${workerResponse.status}: ${errorText}`);
      }

      const workerData = await workerResponse.json();
      const user = workerData.user;
      if (!user) {
        throw new Error('No user data returned from Cloudflare Worker');
      }

      const sessionId = Math.random().toString(36).substring(7);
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
          accessToken: workerData.accessToken || '',
          refreshToken: workerData.refreshToken,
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
          expiresAt: sessionExpiry.toISOString(),
          isActive: true,
        },
      };

      if (this.unifiedStorage) {
        this.unifiedStorage = OAuthStorageHelper.addSession(this.unifiedStorage, userSession);
        await this.persistUnifiedStorage();
      }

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

      const workerData = await workerResponse.json();
      const oauthToken = workerData.oauthToken?.trim();
      const oauthTokenSecret = workerData.oauthTokenSecret?.trim();
      const authUrl = workerData.authUrl?.trim();

      if (!oauthToken || !oauthTokenSecret || !authUrl) {
        throw new Error('X request token response was missing required fields');
      }

      const session: OAuthRequestSession = {
        state: oauthToken,
        redirectUrl,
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
      if (!session) {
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
          provider: 'x',
          oauthToken: oauthToken as string,
          oauthVerifier: oauthVerifier as string,
          oauthTokenSecret: session.oauthTokenSecret,
        }
      );

      if (!workerResponse.ok) {
        const errorText = await workerResponse.text();
        throw new Error(`Worker responded with ${workerResponse.status}: ${errorText}`);
      }

      const workerData = await workerResponse.json();
      const user = workerData.user;
      if (!user) {
        throw new Error('No user data returned from Cloudflare Worker');
      }

      const sessionId = Math.random().toString(36).substring(7);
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
          accessToken: workerData.accessToken || '',
          refreshToken: workerData.refreshToken,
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
          expiresAt: sessionExpiry.toISOString(),
          isActive: true,
        },
      };

      if (this.unifiedStorage) {
        this.unifiedStorage = OAuthStorageHelper.addSession(this.unifiedStorage, userSession);
        await this.persistUnifiedStorage();
      }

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

      const state = `apple::desktop::${Math.random().toString(36).substring(7)}`;
      const redirectUrl = req.query.redirect as string;

      // Store session for callback validation (shared with Google OAuth sessions)
      const session: OAuthRequestSession = {
        state,
        redirectUrl,
        createdAt: new Date(),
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

      // Verify the state matches our stored session (if provided)
      if (state) {
        const session = await this.getOAuthRequestSession(state);
        if (session) {
          // Clean up the session
          await this.removeOAuthRequestSession(state);
        }
      }

      // Call the Cloudflare Worker API to validate the token and get/create the user
      const response = await createDesktopPublicApiClient().request('/users/create-with-oauth', {
        provider: 'apple',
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

      const data = await response.json();

      if (!data.user || !data.sessionId) {
        return res.status(500).json({ error: 'Invalid response from authentication server' });
      }

      // Store the user session locally
      if (!this.unifiedStorage) {
        await this.loadUnifiedStorage();
      }

      const userSession: UserOAuthSession = {
        sessionId: data.sessionId,
        user: {
          ...data.user,
          provider: 'apple',
          providerId: data.user.id,
        },
        session: {
          isActive: true,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(), // 30 days
          lastActivity: new Date().toISOString(),
        },
        tokens: {
          accessToken: data.accessToken || 'apple-oauth-token',
          refreshToken: data.refreshToken,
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

      if (this.unifiedStorage) {
        this.unifiedStorage.userSessions[data.sessionId] = userSession;
        await this.persistUnifiedStorage();
      }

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
        // IPC call without cookie - return the most recent user (assumes single-user desktop app)
        userSession = OAuthStorageHelper.getMostRecentSession(this.unifiedStorage);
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
        userSession = await this.refreshSessionIfNeeded(userSession);
      } catch (error) {
        console.error('❌ [UserOAuth] Session refresh failed:', error);
        // Continue with existing session if refresh fails
      }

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
      const payload = response?.ok
        ? ((await response.json()) as { user?: Record<string, unknown> })
        : null;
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

      const companyAssociation =
        payload?.user &&
        typeof payload.user.company === 'object' &&
        payload.user.company !== null &&
        typeof (payload.user.company as any).companyId === 'string'
          ? {
              companyId: (payload.user.company as any).companyId,
              ...(typeof (payload.user.company as any).companyName === 'string'
                ? { companyName: (payload.user.company as any).companyName }
                : {}),
              ...(typeof (payload.user.company as any).organizationId === 'string'
                ? { organizationId: (payload.user.company as any).organizationId }
                : {}),
            }
          : await this.getCompanyAssociationFromPublicApi(
              userSession.tokens.accessToken,
              baseUser.email
            );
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
    if (!this.unifiedStorage) {
      await this.loadUnifiedStorage();
    }
    if (!this.unifiedStorage) {
      return null;
    }

    const session = OAuthStorageHelper.getMostRecentSession(this.unifiedStorage);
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
      const localDevDevice = await this.getLocalDevRemoteDevice();
      const currentSession = await this.getCurrentActiveSession();
      const currentUserEmail =
        typeof currentSession?.user?.email === 'string'
          ? currentSession.user.email.trim().toLowerCase()
          : '';
      const currentUserId =
        typeof currentSession?.user?.id === 'string' ? currentSession.user.id.trim() : '';
      const rawRegistrations = Array.isArray((payload as any).registrations)
        ? [...(payload as any).registrations]
        : [];
      const ownedRegistrations = rawRegistrations.filter((registration: any) => {
        if (registration?.registrationType !== 'personal') {
          return false;
        }

        const ownerEmail =
          typeof registration?.ownerEmail === 'string'
            ? registration.ownerEmail.trim().toLowerCase()
            : '';
        const ownerUserId =
          typeof registration?.ownerUserId === 'string' ? registration.ownerUserId.trim() : '';

        if (currentUserEmail && ownerEmail === currentUserEmail) {
          return true;
        }

        if (currentUserId && ownerUserId === currentUserId) {
          return true;
        }

        return false;
      });
      const ownedDeviceIds = new Set(
        ownedRegistrations
          .map((registration: any) =>
            typeof registration?.deviceId === 'string' ? registration.deviceId.trim() : ''
          )
          .filter(Boolean)
      );
      const devices = Array.isArray((payload as any).devices)
        ? [...(payload as any).devices].filter(
            (device: any) =>
              typeof device?.deviceId === 'string' && ownedDeviceIds.has(device.deviceId.trim())
          )
        : [];
      const registrations = [...ownedRegistrations];
      if (!localDevDevice) {
        return res.status(response.status).json({
          ...(payload as object),
          success: true,
          devices,
          registrations,
          totalDevices: devices.length,
          totalRegistrations: registrations.length,
        });
      }

      const hasDevice = devices.some(
        (device: any) =>
          typeof device?.deviceId === 'string' && device.deviceId === localDevDevice.deviceId
      );
      if (!hasDevice) {
        devices.unshift({
          deviceId: localDevDevice.deviceId,
          deviceName: localDevDevice.deviceName,
          enabled: true,
          shared: false,
          lastSeen: new Date().toISOString(),
          lastUpdated: new Date().toISOString(),
        });
        registrations.unshift({
          registrationType: 'personal',
          deviceId: localDevDevice.deviceId,
          deviceName: localDevDevice.deviceName,
          enabled: true,
          shared: false,
          lastSeen: new Date().toISOString(),
          lastUpdated: new Date().toISOString(),
          ownerEmail: currentSession?.user?.email ?? null,
          ownerUserId: currentSession?.user?.id ?? null,
        });
      }

      return res.status(response.status).json({
        ...(payload as object),
        success: true,
        devices,
        registrations,
        totalDevices: devices.length,
        totalRegistrations: registrations.length,
      });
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

  private async deleteRemoteDevice(req: Request, res: Response) {
    const deviceId = typeof req.params.deviceId === 'string' ? req.params.deviceId.trim() : '';
    if (!deviceId) {
      return res.status(400).json({ error: 'deviceId is required' });
    }

    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/devices/:deviceId',
      { deviceId },
      {
        failureMessage: 'Failed to delete remote device',
      }
    );
  }

  private async getMyAgents(req: Request, res: Response) {
    const remoteDeviceId =
      typeof req.query.remoteDeviceId === 'string' ? req.query.remoteDeviceId : undefined;
    const localDevDevice = await this.getLocalDevRemoteDevice();
    if (remoteDeviceId && localDevDevice?.deviceId === remoteDeviceId) {
      const session = await this.getCurrentActiveSession();
      return res
        .status(200)
        .json(await this.buildLocalDevRemoteAgentsPayload(session?.user?.email ?? ''));
    }
    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/agents',
      {
        ...(remoteDeviceId ? { remoteDeviceId } : {}),
      } satisfies PublicApiRouteInput<'/users/me/agents'>,
      {
        failureMessage: 'Failed to load agents',
      }
    );
  }

  private async getMyChats(req: Request, res: Response) {
    const remoteDeviceId =
      typeof req.query.remoteDeviceId === 'string' ? req.query.remoteDeviceId : undefined;
    const localDevDevice = await this.getLocalDevRemoteDevice();
    if (remoteDeviceId && localDevDevice?.deviceId === remoteDeviceId) {
      const session = await this.getCurrentActiveSession();
      return res
        .status(200)
        .json(await this.buildLocalDevRemoteChatsPayload(req, session?.user?.email ?? ''));
    }
    const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
    const offsetRaw = typeof req.query.offset === 'string' ? Number(req.query.offset) : undefined;
    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/chats',
      {
        ...(Number.isFinite(limitRaw) ? { limit: limitRaw } : {}),
        ...(Number.isFinite(offsetRaw) ? { offset: offsetRaw } : {}),
        ...(remoteDeviceId ? { remoteDeviceId } : {}),
      } satisfies PublicApiRouteInput<'/users/me/chats'>,
      {
        failureMessage: 'Failed to load chats',
      }
    );
  }

  private async searchMyChats(req: Request, res: Response) {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!q) {
      return res.status(400).json({ error: 'q is required' });
    }

    const remoteDeviceId =
      typeof req.query.remoteDeviceId === 'string' ? req.query.remoteDeviceId : undefined;
    const limitRaw = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/chats/search',
      {
        q,
        ...(Number.isFinite(limitRaw) ? { limit: limitRaw } : {}),
        ...(remoteDeviceId ? { remoteDeviceId } : {}),
      } satisfies PublicApiRouteInput<'/users/me/chats/search'>,
      {
        failureMessage: 'Failed to search chats',
      }
    );
  }

  private async getProviderSettings(_req: Request, res: Response) {
    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/provider-settings',
      {},
      {
        failureMessage: 'Failed to load provider settings',
      }
    );
  }

  private async updateProviderSettings(req: Request, res: Response) {
    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/provider-settings',
      {
        ...(req.body ?? {}),
      },
      {
        failureMessage: 'Failed to update provider settings',
      }
    );
  }

  private async getProviderModels(_req: Request, res: Response) {
    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/provider-models',
      {},
      {
        failureMessage: 'Failed to load provider models',
      }
    );
  }

  private async getComputerMetrics(_req: Request, res: Response) {
    return this.proxyAuthenticatedPublicApiRequest(
      res,
      '/users/me/computer-metrics',
      {},
      {
        failureMessage: 'Failed to load computer metrics',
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

  private async registerScopedRemoteDevice(req: Request, res: Response) {
    try {
      const session = await this.getCurrentActiveSession();
      if (!session?.tokens?.accessToken) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const publicApiClient = createDesktopPublicApiClient() as unknown as {
        request: (path: string, input: unknown, options?: unknown) => Promise<globalThis.Response>;
      };
      const publicApiHeaders = await this.buildPublicApiAuthHeaders(session);
      const response = await publicApiClient.request(
        '/users/me/devices/scoped',
        {
          ...(req.body ?? {}),
        },
        {
          headers: publicApiHeaders,
          signal: AbortSignal.timeout(10000),
        }
      );

      const text = await response.text();
      const payload = text.length > 0 ? JSON.parse(text) : {};
      return res.status(response.status).json(payload);
    } catch (error) {
      return res.status(500).json({
        error: 'Failed to register scoped device',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async getScopedRemoteDevicesForScope(req: Request, res: Response) {
    try {
      const session = await this.getCurrentActiveSession();
      if (!session?.tokens?.accessToken) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const scopeType = typeof req.query.scopeType === 'string' ? req.query.scopeType.trim() : '';
      const scopeId = typeof req.query.scopeId === 'string' ? req.query.scopeId.trim() : '';
      if (!scopeType || !scopeId) {
        return res.status(400).json({ error: 'scopeType and scopeId are required' });
      }

      const publicApiClient = createDesktopPublicApiClient() as unknown as {
        request: (path: string, input: unknown, options?: unknown) => Promise<globalThis.Response>;
      };
      const publicApiHeaders = await this.buildPublicApiAuthHeaders(session);
      const response = await publicApiClient.request(
        '/users/me/devices/scoped/scope',
        {
          scopeType,
          scopeId,
          ...(typeof req.query.companyId === 'string' && req.query.companyId.trim()
            ? { companyId: req.query.companyId.trim() }
            : {}),
          ...(typeof req.query.organizationId === 'string' && req.query.organizationId.trim()
            ? { organizationId: req.query.organizationId.trim() }
            : {}),
          ...(typeof req.query.teamId === 'string' && req.query.teamId.trim()
            ? { teamId: req.query.teamId.trim() }
            : {}),
        },
        {
          headers: publicApiHeaders,
          signal: AbortSignal.timeout(10000),
        }
      );

      const text = await response.text();
      const payload = text.length > 0 ? JSON.parse(text) : {};
      return res.status(response.status).json(payload);
    } catch (error) {
      return res.status(500).json({
        error: 'Failed to load scoped devices for scope',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async getRemoteDeviceRegistrationsForScope(req: Request, res: Response) {
    try {
      const session = await this.getCurrentActiveSession();
      if (!session?.tokens?.accessToken) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const scopeType = typeof req.query.scopeType === 'string' ? req.query.scopeType.trim() : '';
      const scopeId = typeof req.query.scopeId === 'string' ? req.query.scopeId.trim() : '';
      if (!scopeType || !scopeId) {
        return res.status(400).json({ error: 'scopeType and scopeId are required' });
      }

      const publicApiClient = createDesktopPublicApiClient() as unknown as {
        request: (path: string, input: unknown, options?: unknown) => Promise<globalThis.Response>;
      };
      const publicApiHeaders = await this.buildPublicApiAuthHeaders(session);
      const response = await publicApiClient.request(
        '/users/me/devices/scoped/scope/registrations',
        {
          scopeType,
          scopeId,
          ...(typeof req.query.companyId === 'string' && req.query.companyId.trim()
            ? { companyId: req.query.companyId.trim() }
            : {}),
          ...(typeof req.query.organizationId === 'string' && req.query.organizationId.trim()
            ? { organizationId: req.query.organizationId.trim() }
            : {}),
          ...(typeof req.query.teamId === 'string' && req.query.teamId.trim()
            ? { teamId: req.query.teamId.trim() }
            : {}),
        },
        {
          headers: publicApiHeaders,
          signal: AbortSignal.timeout(10000),
        }
      );

      const text = await response.text();
      const payload = text.length > 0 ? JSON.parse(text) : {};
      return res.status(response.status).json(payload);
    } catch (error) {
      return res.status(500).json({
        error: 'Failed to load device registrations for scope',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async registerScopedRemoteDeviceForScope(req: Request, res: Response) {
    try {
      const session = await this.getCurrentActiveSession();
      if (!session?.tokens?.accessToken) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const publicApiClient = createDesktopPublicApiClient() as unknown as {
        request: (path: string, input: unknown, options?: unknown) => Promise<globalThis.Response>;
      };
      const publicApiHeaders = await this.buildPublicApiAuthHeaders(session);
      const response = await publicApiClient.request(
        '/users/me/devices/scoped/scope',
        {
          ...(req.body ?? {}),
        },
        {
          headers: publicApiHeaders,
          signal: AbortSignal.timeout(10000),
        }
      );

      const text = await response.text();
      const payload = text.length > 0 ? JSON.parse(text) : {};
      return res.status(response.status).json(payload);
    } catch (error) {
      return res.status(500).json({
        error: 'Failed to register scoped device for scope',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async deleteScopedRemoteDevice(req: Request, res: Response) {
    try {
      const session = await this.getCurrentActiveSession();
      if (!session?.tokens?.accessToken) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '';
      const scopeType = typeof req.query.scopeType === 'string' ? req.query.scopeType.trim() : '';
      const scopeId = typeof req.query.scopeId === 'string' ? req.query.scopeId.trim() : '';

      if (!deviceId || !scopeType || !scopeId) {
        return res.status(400).json({
          error: 'deviceId, scopeType, and scopeId are required',
        });
      }

      const publicApiClient = createDesktopPublicApiClient() as unknown as {
        request: (path: string, input: unknown, options?: unknown) => Promise<globalThis.Response>;
      };
      const publicApiHeaders = await this.buildPublicApiAuthHeaders(session);
      const response = await publicApiClient.request(
        '/users/me/devices/scoped',
        {
          deviceId,
          scopeType,
          scopeId,
        },
        {
          headers: publicApiHeaders,
          signal: AbortSignal.timeout(10000),
        }
      );

      const text = await response.text();
      const payload = text.length > 0 ? JSON.parse(text) : {};
      return res.status(response.status).json(payload);
    } catch (error) {
      return res.status(500).json({
        error: 'Failed to revoke scoped device',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  private async deleteScopedRemoteDeviceForScope(req: Request, res: Response) {
    try {
      const session = await this.getCurrentActiveSession();
      if (!session?.tokens?.accessToken) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '';
      const scopeType = typeof req.query.scopeType === 'string' ? req.query.scopeType.trim() : '';
      const scopeId = typeof req.query.scopeId === 'string' ? req.query.scopeId.trim() : '';
      if (!deviceId || !scopeType || !scopeId) {
        return res.status(400).json({
          error: 'deviceId, scopeType, and scopeId are required',
        });
      }

      const publicApiClient = createDesktopPublicApiClient() as unknown as {
        request: (path: string, input: unknown, options?: unknown) => Promise<globalThis.Response>;
      };
      const publicApiHeaders = await this.buildPublicApiAuthHeaders(session);
      const response = await publicApiClient.request(
        '/users/me/devices/scoped/scope',
        {
          deviceId,
          scopeType,
          scopeId,
          ...(typeof req.query.companyId === 'string' && req.query.companyId.trim()
            ? { companyId: req.query.companyId.trim() }
            : {}),
          ...(typeof req.query.organizationId === 'string' && req.query.organizationId.trim()
            ? { organizationId: req.query.organizationId.trim() }
            : {}),
          ...(typeof req.query.teamId === 'string' && req.query.teamId.trim()
            ? { teamId: req.query.teamId.trim() }
            : {}),
        },
        {
          headers: publicApiHeaders,
          signal: AbortSignal.timeout(10000),
        }
      );

      const text = await response.text();
      const payload = text.length > 0 ? JSON.parse(text) : {};
      return res.status(response.status).json(payload);
    } catch (error) {
      return res.status(500).json({
        error: 'Failed to revoke scoped device for scope',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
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
      if (!this.unifiedStorage) {
        await this.loadUnifiedStorage();
      }

      const sessionId = req.cookies?.session_id;
      let userSession: UserOAuthSession | null = null;

      if (sessionId && this.unifiedStorage) {
        // REST call with cookie
        userSession = this.unifiedStorage.userSessions[sessionId] || null;
      }

      if (!userSession && this.unifiedStorage) {
        // IPC call without cookie - logout the most recent user (assumes single-user desktop app)
        userSession = OAuthStorageHelper.getMostRecentSession(this.unifiedStorage);
      }

      if (userSession && this.unifiedStorage) {
        // Optionally revoke the refresh token from Google
        if (userSession.tokens.refreshToken) {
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

      res.clearCookie('session_id');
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

      let userSession = OAuthStorageHelper.getMostRecentSession(this.unifiedStorage);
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
          signal: AbortSignal.timeout(15000),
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

      return res.json(
        parsedBody || {
          success: true,
          message:
            'Your account has been deleted. Published agent configs were removed and any active subscription will continue until the end of the current billing period.',
        }
      );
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
      const mostRecentSession = OAuthStorageHelper.getMostRecentSession(unifiedStorage);
      if (mostRecentSession && mostRecentSession.tokens.accessToken) {
        return mostRecentSession.tokens.accessToken;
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
      const session = OAuthStorageHelper.getMostRecentSession(unifiedStorage);
      if (!session || !session.tokens.accessToken) {
        return null;
      }

      const accessToken = session.tokens.accessToken;
      const provider = normalizePublicApiRefreshProvider(session.user.provider) || 'google';

      // Check cache first to avoid repeated Google API calls
      if (
        cachedAccessToken &&
        cachedAccessToken.token === accessToken &&
        Date.now() - cachedAccessToken.validatedAt < TOKEN_VALIDATION_CACHE_TTL_MS
      ) {
        return accessToken;
      }

      // If provider is Google, we can validate against their public API
      if (provider === 'google') {
        // Test if the token is valid by making a quick API call to Google
        const testResponse = await fetch(
          'https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=' + accessToken,
          { signal: AbortSignal.timeout(5000) } // 5 second timeout
        );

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

      const googleSessions = Object.values(unifiedStorage.userSessions)
        .filter(
          session =>
            session.session.isActive &&
            normalizePublicApiRefreshProvider(session.user.provider) === 'google'
        )
        .sort(
          (a, b) =>
            new Date(b.session.lastActivity).getTime() - new Date(a.session.lastActivity).getTime()
        );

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
    } catch {
      return {
        ok: false,
        reason: 'google_oauth_required',
        message: 'Failed to read Google OAuth session storage.',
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

      const refreshableSessions = Object.values(unifiedStorage.userSessions)
        .filter(session => session.session.isActive && session.tokens.refreshToken)
        .sort(
          (a, b) =>
            new Date(b.session.lastActivity).getTime() - new Date(a.session.lastActivity).getTime()
        );

      for (const sessionToRefresh of refreshableSessions) {
        const refreshToken = sessionToRefresh.tokens.refreshToken;
        if (!refreshToken) {
          continue;
        }

        const provider = normalizePublicApiRefreshProvider(sessionToRefresh.user.provider);

        try {
          let newAccessToken: string | undefined;
          let nextRefreshToken: string | undefined;
          let expiresIn = 3600;
          let scopes = normalizeScopeList(undefined, sessionToRefresh.tokens.scopes);

          try {
            const refreshResponse = await createDesktopPublicApiClient().request(
              '/users/refresh-token',
              {
                refreshToken,
                userEmail: sessionToRefresh.user.email,
                provider,
              },
              {
                signal: AbortSignal.timeout(10000), // 10 second timeout
              }
            );

            if (refreshResponse.ok) {
              const tokenData = await refreshResponse.json();
              newAccessToken = tokenData.accessToken || tokenData.access_token;
              nextRefreshToken = tokenData.refreshToken || sessionToRefresh.tokens.refreshToken;
              expiresIn = tokenData.expires_in || tokenData.expiresIn || 3600;
              scopes = normalizeScopeList(tokenData.scopes, sessionToRefresh.tokens.scopes);
            }
          } catch {
            // Allow provider-specific local fallback below when the public API
            // refresh path is unavailable from the desktop runtime.
          }

          if (!newAccessToken && provider === 'google') {
            const localRefresh = await UserOAuthRouter.refreshGoogleAccessTokenLocally(
              refreshToken,
              sessionToRefresh.tokens.scopes
            );
            if (localRefresh) {
              newAccessToken = localRefresh.accessToken;
              nextRefreshToken = localRefresh.refreshToken || sessionToRefresh.tokens.refreshToken;
              expiresIn = localRefresh.expiresIn;
              scopes = localRefresh.scopes;
            }
          }

          if (!newAccessToken) {
            continue;
          }

          const updatedSession: UserOAuthSession = {
            ...sessionToRefresh,
            tokens: {
              ...sessionToRefresh.tokens,
              accessToken: newAccessToken,
              refreshToken: nextRefreshToken,
              expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
              scopes,
            },
            session: {
              ...sessionToRefresh.session,
              lastActivity: new Date().toISOString(),
            },
          };

          const updatedStorage = OAuthStorageHelper.addSession(unifiedStorage, updatedSession);
          await storageManager.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', updatedStorage);

          return newAccessToken;
        } catch {
          continue;
        }
      }

      return null;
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

    try {
      const refreshResponse = await createDesktopPublicApiClient().request(
        '/users/refresh-token',
        {
          refreshToken,
          userEmail: sessionToRefresh.user.email,
          provider,
        },
        {
          signal: AbortSignal.timeout(10000),
        }
      );

      if (refreshResponse.ok) {
        const tokenData = await refreshResponse.json();
        newAccessToken = tokenData.accessToken || tokenData.access_token;
        nextRefreshToken = tokenData.refreshToken || sessionToRefresh.tokens.refreshToken;
        expiresIn = tokenData.expires_in || tokenData.expiresIn || 3600;
        scopes = normalizeScopeList(tokenData.scopes, sessionToRefresh.tokens.scopes);
      }
    } catch {
      // Fall through to the local Google refresh path below.
    }

    if (!newAccessToken) {
      const localRefresh = await UserOAuthRouter.refreshGoogleAccessTokenLocally(
        refreshToken,
        sessionToRefresh.tokens.scopes
      );
      if (localRefresh) {
        newAccessToken = localRefresh.accessToken;
        nextRefreshToken = localRefresh.refreshToken || sessionToRefresh.tokens.refreshToken;
        expiresIn = localRefresh.expiresIn;
        scopes = localRefresh.scopes;
      }
    }

    if (!newAccessToken) {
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
      },
      session: {
        ...sessionToRefresh.session,
        lastActivity: new Date().toISOString(),
      },
    };

    const updatedStorage = OAuthStorageHelper.addSession(unifiedStorage, updatedSession);
    await storageManager.put(OAuthStorageHelper.STORAGE_KEY, 'sessions', updatedStorage);
    return updatedSession;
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
      path: '/remote-devices',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getRemoteDevices'](req, res);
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
      path: '/remote-devices',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['registerRemoteDevice'](req, res);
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
      path: '/users/me/devices/:deviceId',
      method: 'DELETE',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['deleteRemoteDevice'](req, res);
      },
    },
    {
      path: '/users/me/agents',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getMyAgents'](req, res);
      },
    },
    {
      path: '/users/me/chats',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getMyChats'](req, res);
      },
    },
    {
      path: '/users/me/chats/search',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['searchMyChats'](req, res);
      },
    },
    {
      path: '/users/me/provider-settings',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getProviderSettings'](req, res);
      },
    },
    {
      path: '/users/me/provider-settings',
      method: 'PUT',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['updateProviderSettings'](req, res);
      },
    },
    {
      path: '/users/me/provider-models',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getProviderModels'](req, res);
      },
    },
    {
      path: '/users/me/computer-metrics',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getComputerMetrics'](req, res);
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
      path: '/remote-devices/scoped',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['registerScopedRemoteDevice'](req, res);
      },
    },
    {
      path: '/remote-devices/scoped',
      method: 'DELETE',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['deleteScopedRemoteDevice'](req, res);
      },
    },
    {
      path: '/company/devices/scoped',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getScopedRemoteDevicesForScope'](req, res);
      },
    },
    {
      path: '/users/me/devices/scoped/scope',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getScopedRemoteDevicesForScope'](req, res);
      },
    },
    {
      path: '/company/devices/registrations',
      method: 'GET',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['getRemoteDeviceRegistrationsForScope'](req, res);
      },
    },
    {
      path: '/company/devices/scoped',
      method: 'POST',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['registerScopedRemoteDeviceForScope'](req, res);
      },
    },
    {
      path: '/company/devices/scoped',
      method: 'DELETE',
      handler: async (req: Request, res: Response) => {
        return userOAuthRouter['deleteScopedRemoteDeviceForScope'](req, res);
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
