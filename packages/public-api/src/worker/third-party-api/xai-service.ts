export type XaiProxyEnv = {
  XAI_API_KEY?: string;
  XAI_OAUTH_TOKEN?: string;
  XAI_OAUTH_REFRESH_TOKEN?: string;
  XAI_OAUTH_CLIENT_ID?: string;
  XAI_OAUTH_TOKEN_URL?: string;
  XAI_API_BASE_URL?: string;
};

const DEFAULT_XAI_API_BASE_URL = 'https://api.x.ai/v1';
const DEFAULT_XAI_OAUTH_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828';
const DEFAULT_XAI_OAUTH_TOKEN_URL = 'https://auth.x.ai/oauth2/token';

const SUPPORTED_XAI_PREFIXES = [
  '/v1/videos',
  '/v1/videos/generations',
  '/v1/videos/edits',
  '/v1/videos/extensions',
] as const;

const copyUpstreamHeaders = (source: Headers): Headers => {
  const headers = new Headers();
  for (const header of ['accept', 'content-type']) {
    const value = source.get(header);
    if (value) {
      headers.set(header, value);
    }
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
    if (value) {
      headers.set(header, value);
    }
  }
  return headers;
};

const isSupportedXaiPath = (path: string): boolean =>
  SUPPORTED_XAI_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`));

const readJson = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const refreshXaiOAuthToken = async (env: XaiProxyEnv): Promise<string | null> => {
  const refreshToken = env.XAI_OAUTH_REFRESH_TOKEN?.trim();
  if (!refreshToken) return null;

  const tokenUrl = env.XAI_OAUTH_TOKEN_URL?.trim() || DEFAULT_XAI_OAUTH_TOKEN_URL;
  const clientId = env.XAI_OAUTH_CLIENT_ID?.trim() || DEFAULT_XAI_OAUTH_CLIENT_ID;
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
  });

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  const payload = await readJson(response);
  if (!response.ok) {
    console.error('[XaiService] OAuth refresh failed', {
      status: response.status,
      message:
        payload && typeof payload === 'object' && 'error' in payload
          ? String((payload as { error?: unknown }).error)
          : String(payload || response.statusText),
    });
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  const accessToken = (payload as { access_token?: unknown }).access_token;
  return typeof accessToken === 'string' && accessToken.trim() ? accessToken.trim() : null;
};

const resolveXaiBearerToken = async (env: XaiProxyEnv): Promise<string | null> => {
  const apiKey = env.XAI_API_KEY?.trim();
  if (apiKey) return apiKey;
  const refreshed = await refreshXaiOAuthToken(env);
  if (refreshed) return refreshed;
  return env.XAI_OAUTH_TOKEN?.trim() || null;
};

export class XaiService {
  constructor(private readonly env: XaiProxyEnv) {}

  supports(pathname: string): boolean {
    if (!pathname.startsWith('/xai/')) {
      return false;
    }
    return isSupportedXaiPath(pathname.replace(/^\/xai/, '') || '/');
  }

  async handle(request: Request, body: ArrayBuffer): Promise<Response> {
    if (!['GET', 'POST'].includes(request.method.toUpperCase())) {
      return Response.json(
        { error: { code: 'method_not_allowed', message: 'xAI proxy endpoints require GET or POST.' } },
        { status: 405 }
      );
    }

    const token = await resolveXaiBearerToken(this.env);
    if (!token) {
      return Response.json(
        { error: { code: 'xai_api_key_missing', message: 'xAI API token is not configured.' } },
        { status: 503 }
      );
    }

    const requestUrl = new URL(request.url);
    const upstreamBaseUrl = (
      this.env.XAI_API_BASE_URL?.trim() || DEFAULT_XAI_API_BASE_URL
    ).replace(/\/+$/, '');
    const upstreamPath = requestUrl.pathname.replace(/^\/xai/, '') || '/';
    if (!isSupportedXaiPath(upstreamPath)) {
      return Response.json(
        { error: { code: 'xai_route_not_supported', message: 'xAI API route is not supported.' } },
        { status: 404 }
      );
    }

    const normalizedPath = upstreamPath.replace(/^\/v1/, '');
    const upstreamUrl = `${upstreamBaseUrl}${normalizedPath}${requestUrl.search}`;
    const headers = copyUpstreamHeaders(request.headers);
    headers.set('authorization', `Bearer ${token}`);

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
