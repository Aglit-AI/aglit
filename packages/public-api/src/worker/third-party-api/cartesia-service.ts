export type CartesiaProxyEnv = {
  CARTESIA_API_KEY?: string;
  CARTESIA_API_BASE_URL?: string;
  CARTESIA_API_VERSION?: string;
};

const DEFAULT_CARTESIA_API_BASE_URL = 'https://api.cartesia.ai';
const DEFAULT_CARTESIA_VERSION = '2026-03-01';
const SUPPORTED_CARTESIA_PATHS = new Set(['/cartesia/stt', '/cartesia/tts/bytes']);
const CARTESIA_TTS_CACHE_TTL_SECONDS = 60 * 60 * 24 * 30;

const copyUpstreamHeaders = (source: Headers): Headers => {
  const headers = new Headers();
  for (const header of ['accept', 'content-type', 'cartesia-version']) {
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
    'cartesia-request-id',
    'request-id',
  ]) {
    const value = source.get(header);
    if (value) {
      headers.set(header, value);
    }
  }
  return headers;
};

const sha256Hex = async (body: ArrayBuffer): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', body);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
};

const getDefaultCache = (): Cache | null => {
  try {
    const cacheStorage = caches as unknown as { default?: Cache };
    return typeof caches !== 'undefined' ? (cacheStorage.default ?? null) : null;
  } catch {
    return null;
  }
};

const buildTtsCacheRequest = async (
  request: Request,
  body: ArrayBuffer,
  cartesiaVersion: string
): Promise<Request> => {
  const requestUrl = new URL(request.url);
  const bodyHash = await sha256Hex(body);
  const cacheUrl = new URL('https://cartesia-tts-cache.aglit.internal/tts/bytes');
  cacheUrl.searchParams.set('path', requestUrl.pathname);
  cacheUrl.searchParams.set('query', requestUrl.search);
  cacheUrl.searchParams.set('version', cartesiaVersion);
  cacheUrl.searchParams.set('body', bodyHash);
  return new Request(cacheUrl.toString(), { method: 'GET' });
};

export class CartesiaService {
  constructor(private readonly env: CartesiaProxyEnv) {}

  supports(pathname: string): boolean {
    return SUPPORTED_CARTESIA_PATHS.has(pathname);
  }

  async handle(request: Request, body: ArrayBuffer): Promise<Response> {
    if (request.method !== 'POST') {
      return Response.json(
        {
          error: { code: 'method_not_allowed', message: 'Cartesia proxy endpoints require POST.' },
        },
        { status: 405 }
      );
    }

    const apiKey = this.env.CARTESIA_API_KEY?.trim();
    if (!apiKey) {
      return Response.json(
        {
          error: {
            code: 'cartesia_api_key_missing',
            message: 'Cartesia API key is not configured.',
          },
        },
        { status: 503 }
      );
    }

    const requestUrl = new URL(request.url);
    const upstreamBaseUrl = (
      this.env.CARTESIA_API_BASE_URL?.trim() || DEFAULT_CARTESIA_API_BASE_URL
    ).replace(/\/+$/, '');
    const upstreamPath = requestUrl.pathname.replace(/^\/cartesia/, '') || '/';
    const upstreamUrl = `${upstreamBaseUrl}${upstreamPath}${requestUrl.search}`;
    const headers = copyUpstreamHeaders(request.headers);
    headers.set('authorization', `Bearer ${apiKey}`);
    headers.set(
      'cartesia-version',
      headers.get('cartesia-version') || this.env.CARTESIA_API_VERSION || DEFAULT_CARTESIA_VERSION
    );
    const cartesiaVersion = headers.get('cartesia-version') || DEFAULT_CARTESIA_VERSION;
    const tts = requestUrl.pathname === '/cartesia/tts/bytes';
    const privateTake = tts && /(?:^|,)\s*no-store\s*(?:,|$)/i.test(request.headers.get('cache-control') ?? '');
    const shouldCacheTtsBytes = tts && !privateTake;
    const cache = shouldCacheTtsBytes ? getDefaultCache() : null;
    const cacheRequest = cache ? await buildTtsCacheRequest(request, body, cartesiaVersion) : null;

    if (cache && cacheRequest) {
      const cached = await cache.match(cacheRequest);
      if (cached) {
        const cachedHeaders = new Headers(cached.headers);
        cachedHeaders.set('x-aglit-cache', 'hit');
        return new Response(cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers: cachedHeaders,
        });
      }
    }

    const upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      body,
    });

    const responseHeaders = copyResponseHeaders(upstream.headers);
    if (privateTake) {
      responseHeaders.set('cache-control', 'private, no-store');
      responseHeaders.set('x-aglit-cache', 'bypass');
    } else if (shouldCacheTtsBytes && upstream.ok) {
      responseHeaders.set('cache-control', `public, max-age=${CARTESIA_TTS_CACHE_TTL_SECONDS}`);
      responseHeaders.set('x-aglit-cache', 'miss');
    }
    const response = new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
    if (cache && cacheRequest && shouldCacheTtsBytes && upstream.ok) {
      await cache.put(cacheRequest, response.clone());
    }
    return response;
  }
}
