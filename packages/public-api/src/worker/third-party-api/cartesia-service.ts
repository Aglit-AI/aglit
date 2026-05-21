export type CartesiaProxyEnv = {
  CARTESIA_API_KEY?: string;
  CARTESIA_API_BASE_URL?: string;
  CARTESIA_API_VERSION?: string;
};

const DEFAULT_CARTESIA_API_BASE_URL = 'https://api.cartesia.ai';
const DEFAULT_CARTESIA_VERSION = '2026-03-01';
const SUPPORTED_CARTESIA_PATHS = new Set(['/cartesia/stt', '/cartesia/tts/bytes']);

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

export class CartesiaService {
  constructor(private readonly env: CartesiaProxyEnv) {}

  supports(pathname: string): boolean {
    return SUPPORTED_CARTESIA_PATHS.has(pathname);
  }

  async handle(request: Request, body: ArrayBuffer): Promise<Response> {
    if (request.method !== 'POST') {
      return Response.json(
        { error: { code: 'method_not_allowed', message: 'Cartesia proxy endpoints require POST.' } },
        { status: 405 }
      );
    }

    const apiKey = this.env.CARTESIA_API_KEY?.trim();
    if (!apiKey) {
      return Response.json(
        { error: { code: 'cartesia_api_key_missing', message: 'Cartesia API key is not configured.' } },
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

    const upstream = await fetch(upstreamUrl, {
      method: request.method,
      headers,
      body,
    });

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: copyResponseHeaders(upstream.headers),
    });
  }
}
