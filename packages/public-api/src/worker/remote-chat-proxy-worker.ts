import { Hono } from 'hono';
import type { Context } from 'hono';
import type { StatusCode } from 'hono/utils/http-status';
import { HTTPException } from 'hono/http-exception';
import { AuthorizationService } from '../services/authorization-service';
import { UserInformationService } from '../core/services/user-information-service';
import type { AnalyticsEngineDataset, KVNamespace } from '@cloudflare/workers-types';

type HonoRequestContext = Context<{ Bindings: Env; Variables: Variables }>;

type TunnelRegistration = {
  userId: string;
  tunnelUrl: string;
  enabled?: boolean;
};

type AuthenticatedUser = {
  id?: string;
  email: string;
  source: 'oauth-token';
  accessToken?: string;
};

interface Env {
  USER_REGISTRY: KVNamespace;
  ENVIRONMENT: string;
  REMOTE_CHAT_ANALYTICS?: AnalyticsEngineDataset;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
}

type Variables = {
  authService: AuthorizationService;
  userService: UserInformationService;
};

const CHAT_PATH_PREFIX = '/chat';
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' https://accounts.google.com https://apis.google.com; connect-src 'self' https://app.aglit.ai https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://*.aglit.ai https://*.trycloudflare.com wss://*.aglit.ai wss://*.trycloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://lh3.googleusercontent.com https://lh4.googleusercontent.com https://lh5.googleusercontent.com https://lh6.googleusercontent.com; frame-src 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://accounts.google.com; object-src 'none'; upgrade-insecure-requests",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

const ALLOWED_SESSION_SYNC_ORIGINS = new Set([
  'https://app.aglit.ai',
  'http://localhost:6173',
  'http://127.0.0.1:6173',
]);

const ACCESS_TOKEN_COOKIE = 'aglit_access_token';
const REFRESH_TOKEN_COOKIE = 'aglit_refresh_token';
const ACCESS_TOKEN_EXPIRES_COOKIE = 'aglit_access_token_expires_at';

const parseCookieValue = (cookieHeader: string | null | undefined, name: string): string | null => {
  if (!cookieHeader) {
    return null;
  }
  const pattern = new RegExp(`(?:^|;\\s*)${name}=([^;]*)`);
  const match = cookieHeader.match(pattern);
  if (!match) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
};

const setTokenCookies = (
  c: HonoRequestContext,
  authService: AuthorizationService,
  tokens: {
    accessToken?: string | null | undefined;
    refreshToken?: string | null | undefined;
    expiresAt?: string | null | undefined;
    expiresInSeconds?: number | null | undefined;
  }
) => {
  const { accessToken, refreshToken, expiresAt, expiresInSeconds } = tokens;
  const effectiveExpiresIn = expiresInSeconds ?? 3600;

  if (accessToken) {
    const accessTokenOptions = authService.getSecureCookieOptions({
      secure: true,
      sameSite: 'Strict',
      maxAgeSeconds: effectiveExpiresIn,
    });
    c.header(
      'Set-Cookie',
      `${ACCESS_TOKEN_COOKIE}=${encodeURIComponent(accessToken)}; ${accessTokenOptions}`,
      { append: true }
    );
  }

  if (refreshToken) {
    const refreshTokenOptions = authService.getSecureCookieOptions({
      secure: true,
      sameSite: 'Strict',
      maxAgeSeconds: 60 * 60 * 24 * 30,
    });
    c.header(
      'Set-Cookie',
      `${REFRESH_TOKEN_COOKIE}=${encodeURIComponent(refreshToken)}; ${refreshTokenOptions}`,
      { append: true }
    );
  }

  if (expiresAt) {
    const expiresOptions = authService.getSecureCookieOptions({
      secure: true,
      sameSite: 'Strict',
      maxAgeSeconds: effectiveExpiresIn,
    });
    c.header(
      'Set-Cookie',
      `${ACCESS_TOKEN_EXPIRES_COOKIE}=${encodeURIComponent(expiresAt)}; ${expiresOptions}`,
      { append: true }
    );
  }
};

app.use('*', async (c, next) => {
  const userService = new UserInformationService(c.env.USER_REGISTRY);
  const authService = new AuthorizationService(c.env.USER_REGISTRY);
  c.set('userService', userService);
  c.set('authService', authService);
  await next();
});

app.use('*', async (c, next) => {
  await next();
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => {
    c.res.headers.set(key, value);
  });
});

app.get('/health', c =>
  c.json({
    status: 'ok',
    service: 'remote-chat-proxy',
    environment: c.env.ENVIRONMENT,
    timestamp: new Date().toISOString(),
  })
);

app.options('/session/sync', c => {
  const origin = c.req.header('Origin');
  if (!origin || !ALLOWED_SESSION_SYNC_ORIGINS.has(origin)) {
    return c.body(null, 204);
  }

  c.header('Access-Control-Allow-Origin', origin);
  c.header('Access-Control-Allow-Credentials', 'true');
  c.header('Access-Control-Allow-Headers', 'Content-Type');
  c.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
  c.header('Vary', 'Origin');
  return c.body(null, 204);
});

app.post('/session/sync', async c => {
  try {
    const authService = c.get('authService') as AuthorizationService;
    const { sessionId, csrfToken, accessToken, refreshToken, accessTokenExpiresAt } =
      (await c.req.json()) as {
        sessionId?: string;
        csrfToken?: string;
        accessToken?: string | null;
        refreshToken?: string | null;
        accessTokenExpiresAt?: string | null;
      };
    const origin = c.req.header('Origin');

    if (origin && !ALLOWED_SESSION_SYNC_ORIGINS.has(origin)) {
      return c.json({ error: 'origin_not_allowed' }, 403);
    }

    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      return c.json({ error: 'session_id_required' }, 400);
    }

    const normalizedSessionId = sessionId.trim();
    const session = await authService.validateSession(normalizedSessionId);
    if (!session) {
      return c.json({ error: 'session_invalid' }, 401);
    }

    if (
      typeof csrfToken === 'string' &&
      !authService.validateCsrfToken(session.csrfToken, csrfToken)
    ) {
      return c.json({ error: 'csrf_mismatch' }, 403);
    }

    const sessionCookie = `${authService.getSessionCookieName()}=${session.sessionId}; ${authService.getSecureCookieOptions({
      secure: true,
      sameSite: 'Strict',
    })}`;
    const csrfCookie = `${authService.getCsrfCookieName()}=${encodeURIComponent(session.csrfToken)}; ${authService.getCsrfCookieOptions({
      secure: true,
      sameSite: 'Strict',
    })}`;

    c.header('Set-Cookie', sessionCookie);
    c.header('Set-Cookie', csrfCookie, { append: true });

    const expiresAtDate = accessTokenExpiresAt ? new Date(accessTokenExpiresAt) : null;
    const expiresInSeconds = expiresAtDate
      ? Math.max(1, Math.floor((expiresAtDate.getTime() - Date.now()) / 1000))
      : undefined;

    if (accessToken) {
      const tokenOptions = authService.getSecureCookieOptions({
        secure: true,
        sameSite: 'Strict',
        maxAgeSeconds: expiresInSeconds ?? 3600,
      });
      c.header(
        'Set-Cookie',
        `aglit_access_token=${encodeURIComponent(accessToken)}; ${tokenOptions}`,
        { append: true }
      );
    }

    if (refreshToken) {
      const refreshOptions = authService.getSecureCookieOptions({
        secure: true,
        sameSite: 'Strict',
        maxAgeSeconds: 60 * 60 * 24 * 30,
      });
      c.header(
        'Set-Cookie',
        `aglit_refresh_token=${encodeURIComponent(refreshToken)}; ${refreshOptions}`,
        { append: true }
      );
    }

    if (accessTokenExpiresAt) {
      const expiresOptions = authService.getSecureCookieOptions({
        secure: true,
        sameSite: 'Strict',
        maxAgeSeconds: expiresInSeconds ?? 3600,
      });
      c.header(
        'Set-Cookie',
        `aglit_access_token_expires_at=${encodeURIComponent(accessTokenExpiresAt)}; ${expiresOptions}`,
        { append: true }
      );
    }

    if (accessToken || refreshToken || accessTokenExpiresAt) {
      await authService.storeSessionTokens(normalizedSessionId, {
        accessToken: accessToken ?? undefined,
        refreshToken: refreshToken ?? undefined,
        expiresAt: accessTokenExpiresAt ?? undefined,
        expiresInSeconds,
      });
    }

    if (origin) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Vary', 'Origin');
    }

    return c.json({ success: true });
  } catch (error) {
    console.error('[RemoteChatProxy] session sync failed:', error);
    return c.json({ error: 'internal_error' }, 500);
  }
});

const resolveAuthenticatedUser = async (
  c: HonoRequestContext
): Promise<AuthenticatedUser | null> => {
  const authService = c.get('authService') as AuthorizationService;
  const userService = c.get('userService') as UserInformationService;

  const mapTokenToUser = async (token: string) => {
    const info = await authService.verifyGoogleToken(token);
    if (!info?.email) {
      return null;
    }
    const normalizedEmail = info.email.toLowerCase();
    try {
      const user = await userService.getUserByEmail(normalizedEmail);
      if (user) {
        return { email: normalizedEmail, id: user.id };
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Failed to load user by email', normalizedEmail, error);
    }
    return { email: normalizedEmail, id: `google_${info.id}` };
  };

  const bearerToken =
    c.req.header('x-aglit-authorization') ?? c.req.header('Authorization') ?? c.req.header('authorization');

  if (bearerToken && bearerToken.startsWith('Bearer ')) {
    const token = bearerToken.substring(7).trim();
    const mappedUser = await mapTokenToUser(token);
    if (mappedUser) {
      return {
        email: mappedUser.email,
        id: mappedUser.id,
        source: 'oauth-token',
        accessToken: token,
      };
    }
  }

  const cookieHeader = c.req.header('cookie') ?? c.req.header('Cookie') ?? null;
  const sessionId = authService.extractSessionFromCookie(cookieHeader);
  const cookieAccessToken = parseCookieValue(cookieHeader, ACCESS_TOKEN_COOKIE);
  const cookieRefreshToken = parseCookieValue(cookieHeader, REFRESH_TOKEN_COOKIE);
  const cookieExpiresAt = parseCookieValue(cookieHeader, ACCESS_TOKEN_EXPIRES_COOKIE);

  if (cookieAccessToken) {
    const mappedUser = await mapTokenToUser(cookieAccessToken);
    if (mappedUser) {
      return {
        email: mappedUser.email,
        id: mappedUser.id,
        source: 'oauth-token',
        accessToken: cookieAccessToken,
      };
    }
  }

  if (cookieRefreshToken) {
    try {
      const refreshed = await authService.refreshAccessToken(
        cookieRefreshToken,
        c.env.GOOGLE_CLIENT_ID,
        c.env.GOOGLE_CLIENT_SECRET
      );
      if (refreshed?.accessToken) {
        const mappedUser = await mapTokenToUser(refreshed.accessToken);
        if (mappedUser) {
          const expiresAt = typeof refreshed.expiresIn === 'number'
            ? new Date(Date.now() + refreshed.expiresIn * 1000).toISOString()
            : cookieExpiresAt ?? null;

          setTokenCookies(c, authService, {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken ?? cookieRefreshToken,
            expiresAt,
            expiresInSeconds: refreshed.expiresIn ?? null,
          });

          if (sessionId) {
            await authService.storeSessionTokens(sessionId, {
              accessToken: refreshed.accessToken,
              refreshToken: refreshed.refreshToken ?? cookieRefreshToken,
              expiresAt: expiresAt ?? undefined,
              expiresInSeconds: refreshed.expiresIn,
            });
          }

          return {
            email: mappedUser.email,
            id: mappedUser.id,
            source: 'oauth-token',
            accessToken: refreshed.accessToken,
          };
        }
      }
    } catch (error) {
      console.warn('[RemoteChatProxy] Refresh with cookie token failed', error);
    }
  }

  if (sessionId) {
    let session: Awaited<ReturnType<typeof authService.validateSession>> | null = null;
    try {
      session = await authService.validateSession(sessionId);
    } catch (error) {
      console.error('[RemoteChatProxy] Session validation failed', error);
      session = null;
    }

    if (session) {
      const tokenRecord = await authService.getSessionTokens(sessionId);
      if (!tokenRecord) {
        console.warn('[RemoteChatProxy] No cached OAuth tokens for session', sessionId.substring(0, 8));
      }

      let accessToken = tokenRecord?.accessToken ?? cookieAccessToken ?? undefined;
      let refreshToken = tokenRecord?.refreshToken ?? cookieRefreshToken ?? undefined;
      let expiresAt = tokenRecord?.expiresAt ?? cookieExpiresAt ?? null;

      const expiresMs = expiresAt ? Date.parse(expiresAt) : null;
      const needsRefresh =
        !accessToken || (expiresMs !== null && expiresMs - Date.now() < 60 * 1000);

      if (needsRefresh && refreshToken) {
        const refreshed = await authService.refreshAccessToken(
          refreshToken,
          c.env.GOOGLE_CLIENT_ID,
          c.env.GOOGLE_CLIENT_SECRET
        );

        if (refreshed) {
          accessToken = refreshed.accessToken;
          refreshToken = refreshed.refreshToken ?? refreshToken;
          expiresAt = typeof refreshed.expiresIn === 'number'
            ? new Date(Date.now() + refreshed.expiresIn * 1000).toISOString()
            : expiresAt;

          await authService.storeSessionTokens(sessionId, {
            accessToken,
            refreshToken,
            expiresAt: expiresAt ?? undefined,
            expiresInSeconds: refreshed.expiresIn,
          });

          setTokenCookies(c, authService, {
            accessToken,
            refreshToken,
            expiresAt,
            expiresInSeconds: refreshed.expiresIn ?? null,
          });

          console.log('[RemoteChatProxy] Refreshed Google token for session', sessionId.substring(0, 8));
        } else {
          console.warn('[RemoteChatProxy] Failed to refresh Google token for session', sessionId.substring(0, 8));
        }
      }

      if (accessToken) {
        const mappedUser = await mapTokenToUser(accessToken);
        if (mappedUser) {
          const remainingSeconds = expiresMs ? Math.max(1, Math.floor((expiresMs - Date.now()) / 1000)) : null;
          setTokenCookies(c, authService, {
            accessToken,
            refreshToken,
            expiresAt,
            expiresInSeconds: remainingSeconds,
          });

          return {
            email: mappedUser.email,
            id: mappedUser.id,
            source: 'oauth-token',
            accessToken,
          };
        }
      } else {
        console.warn('[RemoteChatProxy] Missing access token after session lookup', sessionId.substring(0, 8));
      }
    }
  }

  return null;
};


const getTunnelRegistration = async (
  c: HonoRequestContext,
  userId: string
): Promise<TunnelRegistration | null> => {
  const record = await c.env.USER_REGISTRY.get(`user-tunnel:${userId}`, 'text');
  if (!record) {
    return null;
  }
  try {
    return JSON.parse(record) as TunnelRegistration;
  } catch (error) {
    console.error('[RemoteChatProxy] Failed to parse tunnel registration:', error);
    return null;
  }
};

const createProxiedRequest = (
  original: Request,
  targetUrl: string,
  user: AuthenticatedUser
): Request => {
  const headers = new Headers(original.headers);

  // Remove sensitive headers so we never leak end-user credentials or cookies
  headers.delete('authorization');
  headers.delete('Authorization');
  headers.delete('x-aglit-authorization');
  headers.delete('cookie');
  headers.delete('Cookie');

  headers.set('cf-access-authenticated-user-email', user.email);
  headers.set('x-cloudflare-oauth-email', user.email);
  headers.set('x-aglit-user-email', user.email);
  if (user.id) {
    headers.set('x-aglit-user-id', user.id);
  }
  if (user.accessToken) {
    headers.set('x-aglit-user-token', user.accessToken);
  }
  if (user.accessToken) {
    headers.set('x-aglit-auth-mode', 'oauth');
  }
  headers.set('x-forwarded-host', new URL(original.url).host);
  headers.set('x-forwarded-proto', 'https');
  headers.delete('host');

  const init: RequestInit = {
    method: original.method,
    headers,
    redirect: 'manual',
  };

  if (!SAFE_HTTP_METHODS.has(original.method.toUpperCase())) {
    init.body = original.body;
  }

  return new Request(targetUrl, init);
};

const escapeForScript = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/`/g, '\\x60').replace(/</g, '\\x3C').replace(/>/g, '\\x3E').replace(/'/g, '\\x27');

const injectRemoteUserBootstrap = (html: string, user: AuthenticatedUser): string => {
  if (!user.accessToken) {
    return html;
  }

  const token = escapeForScript(user.accessToken);
  const email = escapeForScript(user.email);
  const script = `\n<script id="aglit-remote-user-bootstrap">` +
    `window.__AGLIT_REMOTE_USER_TOKEN__ = '${token}';` +
    `window.__AGLIT_REMOTE_USER_EMAIL__ = '${email}';` +
    `</script>`;

  const headTagRegex = /<head([^>]*)>/i;
  if (headTagRegex.test(html)) {
    return html.replace(headTagRegex, (_, attrs) => `<head${attrs}>${script}`);
  }

  return `${script}${html}`;
};

app.all('*', async (c) => {
  const start = Date.now();
  const url = new URL(c.req.url);

  const rawAuthHeader = c.req.header('Authorization') ?? c.req.header('authorization');
  if (rawAuthHeader) {
    console.log('[RemoteChatProxy] Incoming Authorization header', rawAuthHeader.slice(0, 16));
  } else {
    console.log('[RemoteChatProxy] No Authorization header on request', url.pathname);
  }

  if (!url.pathname.startsWith(CHAT_PATH_PREFIX)) {
    return fetch(c.req.raw);
  }

  const authenticatedUser = await resolveAuthenticatedUser(c);
  if (!authenticatedUser) {
    throw new HTTPException(401, {
      message: 'Unauthorized: Missing Cloudflare Access headers or Google OAuth token',
    });
  }

  const userService = c.get('userService') as UserInformationService;
  const user = await userService.getUserByEmail(authenticatedUser.email);
  if (!user) {
    throw new HTTPException(404, { message: 'User not found for authenticated email' });
  }

  const tunnelInfo = await getTunnelRegistration(c, user.id);
  if (!tunnelInfo?.tunnelUrl || tunnelInfo.enabled === false) {
    throw new HTTPException(404, {
      message: 'Remote access tunnel not registered for this user',
    });
  }

  const targetUrl = `${tunnelInfo.tunnelUrl}${url.pathname}${url.search}`;

  try {
    const proxiedRequest = createProxiedRequest(c.req.raw, targetUrl, authenticatedUser);
    const response = await fetch(proxiedRequest);

    if (authenticatedUser.accessToken) {
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        const html = await response.text();
        const injectedHtml = injectRemoteUserBootstrap(html, authenticatedUser);
        const headers = new Headers(response.headers);
        headers.delete('content-length');
        return new Response(injectedHtml, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
    }

    return response;
  } catch (error) {
    console.error('[RemoteChatProxy] Proxy error:', error);
    throw new HTTPException(502, { message: 'Failed to proxy remote chat request' });
  }
});

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: err.message, status: err.status }, err.status);
  }
  console.error('[RemoteChatProxy] Unhandled error:', err);
  return c.json({ error: 'Internal Server Error' }, 500);
});

app.notFound((c) =>
  c.json(
    {
      error: 'Not Found',
      message: `Route ${c.req.method} ${c.req.path} not handled by remote chat proxy`,
    },
    404
  )
);

export default app;
