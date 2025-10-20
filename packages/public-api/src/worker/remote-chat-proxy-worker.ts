import { Hono } from 'hono';
import type { Context } from 'hono';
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
    return c.text('', 204);
  }

  c.header('Access-Control-Allow-Origin', origin);
  c.header('Access-Control-Allow-Credentials', 'true');
  c.header('Access-Control-Allow-Headers', 'Content-Type');
  c.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
  c.header('Vary', 'Origin');
  return c.text('', 204);
});

app.post('/session/sync', async c => {
  try {
    const authService = c.get('authService') as AuthorizationService;
    const { sessionId, csrfToken } = await c.req.json();
    const origin = c.req.header('Origin');

    if (origin && !ALLOWED_SESSION_SYNC_ORIGINS.has(origin)) {
      return c.json({ error: 'origin_not_allowed' }, 403);
    }

    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      return c.json({ error: 'session_id_required' }, 400);
    }

    const session = await authService.validateSession(sessionId.trim());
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
    const expireSession = authService.getSecureCookieOptions({
      secure: true,
      sameSite: 'Strict',
      maxAgeSeconds: 0,
    });
    const expireCsrf = authService.getCsrfCookieOptions({
      secure: true,
      sameSite: 'Strict',
      maxAgeSeconds: 0,
    });
    c.header('Set-Cookie', `${authService.getSessionCookieName()}=; ${expireSession}`, { append: true });
    c.header('Set-Cookie', `${authService.getCsrfCookieName()}=; ${expireCsrf}`, { append: true });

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
  const bearerHeader =
    c.req.header('x-aglit-authorization') ?? c.req.header('Authorization') ?? c.req.header('authorization');

  if (bearerHeader && bearerHeader.startsWith('Bearer ')) {
    const accessToken = bearerHeader.substring(7).trim();
    const googleUserInfo = await authService.verifyGoogleToken(accessToken);
    if (googleUserInfo?.email) {
      return {
        email: googleUserInfo.email.toLowerCase(),
        id: `google_${googleUserInfo.id}`,
        source: 'oauth-token',
        accessToken,
      };
    }
  }

  const cookieHeader = c.req.header('cookie') ?? c.req.header('Cookie');
  if (cookieHeader) {
    const sessionId = authService.extractSessionFromCookie(cookieHeader);
    if (sessionId) {
      const session = await authService.validateSession(sessionId);
      if (session) {
        const userService = c.get('userService') as UserInformationService;
        const tokenRecord = await authService.getSessionTokens(sessionId);
        if (!tokenRecord) {
          console.warn('[RemoteChatProxy] No cached OAuth tokens for session', sessionId.substring(0, 8));
        }
        let accessToken = tokenRecord?.accessToken;
        let refreshToken = tokenRecord?.refreshToken;

        if (!refreshToken || !accessToken) {
          try {
            const { user } = await userService.getUser(session.userId);
            refreshToken = refreshToken ?? user.googleRefreshToken ?? undefined;
            if (!accessToken || !tokenRecord?.expiresAt) {
              if (user.googleAccessToken && user.googleAccessTokenExpiresAt) {
                const expiryMs = new Date(user.googleAccessTokenExpiresAt).getTime();
                if (!Number.isNaN(expiryMs) && expiryMs > Date.now() + 60 * 1000) {
                  accessToken = user.googleAccessToken;
                }
              }
            }
          } catch (error) {
            console.warn('[RemoteChatProxy] Failed to load user record for session', sessionId.substring(0, 8), error);
          }
        }

        const expiresAt = tokenRecord?.expiresAt ? new Date(tokenRecord.expiresAt).getTime() : null;
        const needsRefresh =
          !accessToken || (expiresAt !== null && expiresAt - Date.now() < 60 * 1000);

        if (needsRefresh) {
          accessToken = undefined;

          if (refreshToken) {
            const refreshed = await authService.refreshAccessToken(
              refreshToken,
              c.env.GOOGLE_CLIENT_ID,
              c.env.GOOGLE_CLIENT_SECRET
            );

            if (refreshed) {
              accessToken = refreshed.accessToken;
              refreshToken = refreshed.refreshToken ?? refreshToken;
              await authService.storeSessionTokens(sessionId, {
                accessToken,
                refreshToken,
                expiresInSeconds: refreshed.expiresIn,
              });
              try {
                await userService.updateUser(session.userId, {
                  googleRefreshToken: refreshToken ?? null,
                  googleAccessToken: accessToken ?? null,
                  googleAccessTokenExpiresAt:
                    typeof refreshed.expiresIn === 'number'
                      ? new Date(Date.now() + refreshed.expiresIn * 1000).toISOString()
                      : null,
                });
              } catch (error) {
                console.warn('[RemoteChatProxy] Failed to persist refreshed tokens for session', sessionId.substring(0, 8), error);
              }
              console.log('[RemoteChatProxy] Refreshed Google token for session', sessionId.substring(0, 8));
            } else {
              console.warn('[RemoteChatProxy] Failed to refresh Google token for session', sessionId.substring(0, 8));
            }
          } else {
            console.warn('[RemoteChatProxy] No refresh token stored for session', sessionId.substring(0, 8));
          }
        }

        if (accessToken) {
          console.log('[RemoteChatProxy] Authenticated via session', sessionId.substring(0, 8));
          return {
            email: session.email.toLowerCase(),
            id: session.userId,
            source: 'oauth-token',
            accessToken,
          };
        } else {
          console.warn('[RemoteChatProxy] Missing access token after session lookup', sessionId.substring(0, 8));
        }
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
