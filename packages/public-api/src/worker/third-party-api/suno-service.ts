export type SunoProxyEnv = {
  SUNO_COOKIE?: string;
  SUNO_BEARER_TOKEN?: string;
  SUNO_API_BASE_URL?: string;
  SUNO_WEB_API_BASE_URL?: string;
  SUNO_AUTH_BASE_URL?: string;
  SUNO_DEVICE_ID?: string;
  SUNO_CLERK_API_VERSION?: string;
  SUNO_CLERK_JS_VERSION?: string;
};

const DEFAULT_SUNO_API_BASE_URL = 'https://studio-api.prod.suno.com/api';
const DEFAULT_SUNO_WEB_API_BASE_URL = 'https://studio-api-prod.suno.com/api';
const DEFAULT_SUNO_AUTH_BASE_URL = 'https://auth.suno.com/v1/client';
const DEFAULT_SUNO_CLERK_API_VERSION = '2025-11-10';
const DEFAULT_SUNO_CLERK_JS_VERSION = '5.117.0';

const SUPPORTED_SUNO_PREFIXES = [
  '/api/billing/info',
  '/api/feed/v2',
  '/api/feed/v3',
  '/api/gen',
  '/api/generate/v2',
  '/api/generate/v2-web',
  '/api/generate/lyrics',
  '/api/generate/concat/v2',
  '/api/clip',
  '/api/uploads/audio',
  '/api/user/get_user_session_id',
] as const;

const copyUpstreamHeaders = (source: Headers): Headers => {
  const headers = new Headers();
  for (const header of ['accept', 'content-type']) {
    const value = source.get(header);
    if (value) headers.set(header, value);
  }
  return headers;
};

const copyResponseHeaders = (source: Headers): Headers => {
  const headers = new Headers();
  for (const header of [
    'content-type',
    'content-length',
    'cache-control',
    'request-id',
    'x-request-id',
  ]) {
    const value = source.get(header);
    if (value) headers.set(header, value);
  }
  return headers;
};

const isSupportedSunoPath = (path: string): boolean =>
  SUPPORTED_SUNO_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`));

const readJson = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const toNonEmptyString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

const parseCookieValue = (cookie: string, name: string): string | null => {
  for (const part of cookie.split(';')) {
    const [rawKey, ...rawValue] = part.trim().split('=');
    if (rawKey === name) {
      const value = rawValue.join('=').trim();
      return value ? value : null;
    }
  }
  return null;
};

const buildClerkHeaders = (cookie: string): HeadersInit => {
  const clientToken = parseCookieValue(cookie, '__client');
  return {
    accept: 'application/json',
    cookie,
    ...(clientToken ? { authorization: clientToken } : {}),
  };
};

const resolveSunoBearerToken = async (env: SunoProxyEnv): Promise<string | null> => {
  const cookie = env.SUNO_COOKIE?.trim();
  if (!cookie) return env.SUNO_BEARER_TOKEN?.trim() || null;

  const authBaseUrl = (env.SUNO_AUTH_BASE_URL?.trim() || DEFAULT_SUNO_AUTH_BASE_URL).replace(
    /\/+$/,
    ''
  );
  const clerkApiVersion = env.SUNO_CLERK_API_VERSION?.trim() || DEFAULT_SUNO_CLERK_API_VERSION;
  const clerkJsVersion = env.SUNO_CLERK_JS_VERSION?.trim() || DEFAULT_SUNO_CLERK_JS_VERSION;
  const clientUrl = `${authBaseUrl}?__clerk_api_version=${encodeURIComponent(
    clerkApiVersion
  )}&_clerk_js_version=${encodeURIComponent(clerkJsVersion)}`;
  const clientResponse = await fetch(clientUrl, {
    method: 'GET',
    headers: buildClerkHeaders(cookie),
  });
  const clientPayload = await readJson(clientResponse);
  if (!clientResponse.ok || !clientPayload || typeof clientPayload !== 'object') {
    console.error('[SunoService] Failed to resolve Clerk client session', {
      status: clientResponse.status,
    });
    return null;
  }

  const response = (clientPayload as { response?: Record<string, unknown> }).response;
  const sessionId =
    toNonEmptyString(response?.last_active_session_id) ||
    toNonEmptyString(response?.lastActiveSessionId);
  if (!sessionId) return null;

  const tokenUrl = `${authBaseUrl}/sessions/${encodeURIComponent(
    sessionId
  )}/tokens?__clerk_api_version=${encodeURIComponent(
    clerkApiVersion
  )}&_clerk_js_version=${encodeURIComponent(clerkJsVersion)}`;
  const tokenResponse = await fetch(tokenUrl, {
    method: 'POST',
    headers: buildClerkHeaders(cookie),
  });
  const tokenPayload = await readJson(tokenResponse);
  if (!tokenResponse.ok || !tokenPayload || typeof tokenPayload !== 'object') {
    console.error('[SunoService] Failed to mint Clerk token', { status: tokenResponse.status });
    return null;
  }
  return toNonEmptyString((tokenPayload as { jwt?: unknown }).jwt);
};

export class SunoService {
  constructor(private readonly env: SunoProxyEnv) {}

  supports(pathname: string): boolean {
    if (!pathname.startsWith('/suno/')) return false;
    return isSupportedSunoPath(pathname.replace(/^\/suno/, '') || '/');
  }

  async handle(request: Request, body: ArrayBuffer): Promise<Response> {
    if (!['GET', 'POST'].includes(request.method.toUpperCase())) {
      return Response.json(
        { error: { code: 'method_not_allowed', message: 'Suno proxy endpoints require GET or POST.' } },
        { status: 405 }
      );
    }

    const token = await resolveSunoBearerToken(this.env);
    if (!token) {
      return Response.json(
        {
          error: {
            code: 'suno_auth_missing',
            message: 'Suno auth is not configured. Set SUNO_COOKIE or SUNO_BEARER_TOKEN.',
          },
        },
        { status: 503 }
      );
    }

    const requestUrl = new URL(request.url);
    const upstreamPath = requestUrl.pathname.replace(/^\/suno/, '') || '/';
    if (!isSupportedSunoPath(upstreamPath)) {
      return Response.json(
        { error: { code: 'suno_route_not_supported', message: 'Suno API route is not supported.' } },
        { status: 404 }
      );
    }

    const usesWebApiHost =
      upstreamPath.startsWith('/api/generate/v2-web') || upstreamPath.startsWith('/api/feed/v3');
    const upstreamBaseUrl = (
      usesWebApiHost
        ? this.env.SUNO_WEB_API_BASE_URL?.trim() || DEFAULT_SUNO_WEB_API_BASE_URL
        : this.env.SUNO_API_BASE_URL?.trim() || DEFAULT_SUNO_API_BASE_URL
    ).replace(/\/+$/, '');
    const normalizedPath = upstreamPath.replace(/^\/api/, '');
    const upstreamUrl = `${upstreamBaseUrl}${normalizedPath}${requestUrl.search}`;
    const headers = copyUpstreamHeaders(request.headers);
    headers.set('authorization', `Bearer ${token}`);
    const deviceId = this.env.SUNO_DEVICE_ID?.trim();
    if (deviceId) headers.set('device-id', deviceId);
    if (this.env.SUNO_COOKIE?.trim()) headers.set('cookie', this.env.SUNO_COOKIE.trim());

    const upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      body: request.method === 'GET' ? undefined : body,
    });

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: copyResponseHeaders(upstream.headers),
    });
  }
}
