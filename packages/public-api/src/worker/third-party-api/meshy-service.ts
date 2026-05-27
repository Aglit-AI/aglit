export type MeshyProxyEnv = {
  MESHY_API_KEY?: string;
  MESHY_API_BASE_URL?: string;
};

const DEFAULT_MESHY_API_BASE_URL = 'https://api.meshy.ai';

const SUPPORTED_MESHY_PREFIXES = [
  '/openapi/v1/balance',
  '/openapi/v2/text-to-3d',
  '/openapi/v1/image-to-3d',
  '/openapi/v1/multi-image-to-3d',
  '/openapi/v1/remesh',
  '/openapi/v1/retexture',
  '/openapi/v1/rigging',
  '/openapi/v1/animations',
  '/openapi/v1/print/analyze',
  '/openapi/v1/print/repair',
  '/openapi/v1/print/multi-color',
  '/openapi/v1/text-to-image',
  '/openapi/v1/image-to-image',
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

const isSupportedMeshyPath = (path: string): boolean =>
  SUPPORTED_MESHY_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`));

export class MeshyService {
  constructor(private readonly env: MeshyProxyEnv) {}

  supports(pathname: string): boolean {
    if (!pathname.startsWith('/meshy/')) {
      return false;
    }
    return isSupportedMeshyPath(pathname.replace(/^\/meshy/, '') || '/');
  }

  async handle(request: Request, body: ArrayBuffer): Promise<Response> {
    if (!['GET', 'POST', 'DELETE'].includes(request.method.toUpperCase())) {
      return Response.json(
        { error: { code: 'method_not_allowed', message: 'Meshy proxy endpoints require GET, POST, or DELETE.' } },
        { status: 405 }
      );
    }

    const apiKey = this.env.MESHY_API_KEY?.trim();
    if (!apiKey) {
      return Response.json(
        { error: { code: 'meshy_api_key_missing', message: 'Meshy API key is not configured.' } },
        { status: 503 }
      );
    }

    const requestUrl = new URL(request.url);
    const upstreamBaseUrl = (
      this.env.MESHY_API_BASE_URL?.trim() || DEFAULT_MESHY_API_BASE_URL
    ).replace(/\/+$/, '');
    const upstreamPath = requestUrl.pathname.replace(/^\/meshy/, '') || '/';
    if (!isSupportedMeshyPath(upstreamPath)) {
      return Response.json(
        { error: { code: 'meshy_route_not_supported', message: 'Meshy API route is not supported.' } },
        { status: 404 }
      );
    }

    const upstreamUrl = `${upstreamBaseUrl}${upstreamPath}${requestUrl.search}`;
    const headers = copyUpstreamHeaders(request.headers);
    headers.set('authorization', `Bearer ${apiKey}`);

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
