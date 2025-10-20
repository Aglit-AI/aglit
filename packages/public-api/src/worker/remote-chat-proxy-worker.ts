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
  source: 'cloudflare-access' | 'oauth-token';
};

interface Env {
  USER_REGISTRY: KVNamespace;
  ENVIRONMENT: string;
  REMOTE_CHAT_ANALYTICS?: AnalyticsEngineDataset;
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
    "default-src 'self'; script-src 'self' https://accounts.google.com https://apis.google.com; connect-src 'self' https://api.aglit.ai https://api.github.com https://accounts.google.com https://oauth2.googleapis.com https://www.googleapis.com https://*.aglit.ai https://*.trycloudflare.com wss://*.aglit.ai wss://*.trycloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://lh3.googleusercontent.com https://lh4.googleusercontent.com https://lh5.googleusercontent.com https://lh6.googleusercontent.com; frame-src 'self' https://accounts.google.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://accounts.google.com; object-src 'none'; upgrade-insecure-requests",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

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

const resolveAuthenticatedUser = async (
  c: HonoRequestContext
): Promise<AuthenticatedUser | null> => {
  const authService = c.get('authService') as AuthorizationService;
  const headerEmail =
    c.req.header('cf-access-authenticated-user-email') ||
    c.req.header('x-cloudflare-oauth-email');

  if (headerEmail) {
    return { email: headerEmail.trim().toLowerCase(), source: 'cloudflare-access' };
  }

  const authHeader = c.req.header('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const accessToken = authHeader.substring(7);
    const googleUserInfo = await authService.verifyGoogleToken(accessToken);
    if (googleUserInfo?.email) {
      return {
        email: googleUserInfo.email.toLowerCase(),
        id: `google_${googleUserInfo.id}`,
        source: 'oauth-token',
      };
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
  email: string
): Request => {
  const headers = new Headers(original.headers);

  // Remove sensitive headers so we never leak end-user credentials or cookies
  headers.delete('authorization');
  headers.delete('Authorization');
  headers.delete('cookie');
  headers.delete('Cookie');

  headers.set('cf-access-authenticated-user-email', email);
  headers.set('x-cloudflare-oauth-email', email);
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

app.all('*', async (c) => {
  const start = Date.now();
  const url = new URL(c.req.url);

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
    const proxiedRequest = createProxiedRequest(c.req.raw, targetUrl, authenticatedUser.email);
    const response = await fetch(proxiedRequest);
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
