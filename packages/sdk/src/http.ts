export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export class HttpError extends Error {
  readonly status: number;
  readonly statusText: string;
  readonly url: string;
  readonly body: unknown;

  constructor(params: { status: number; statusText: string; url: string; body: unknown }) {
    super(`HTTP ${params.status} ${params.statusText} (${params.url})`);
    this.name = 'HttpError';
    this.status = params.status;
    this.statusText = params.statusText;
    this.url = params.url;
    this.body = params.body;
  }
}

export async function parseResponseBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    const text = await response.text();
    if (!text) return null;
    return JSON.parse(text);
  }

  const text = await response.text();
  return text.length ? text : null;
}

export function buildUrl(params: {
  baseUrl: string;
  path: string;
  query?: Record<string, unknown> | undefined;
}): string {
  const url = new URL(params.path, params.baseUrl);

  if (params.query) {
    for (const [key, value] of Object.entries(params.query)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item === undefined || item === null) continue;
          url.searchParams.append(key, String(item));
        }
        continue;
      }
      url.searchParams.set(key, String(value));
    }
  }

  return url.toString();
}

export function compilePath(pathTemplate: string, pathParams?: Record<string, unknown> | undefined): string {
  if (!pathParams) return pathTemplate;
  return pathTemplate.replace(/\{([^}]+)\}/g, (match, name) => {
    if (!(name in pathParams)) return match;
    return encodeURIComponent(String(pathParams[name]));
  });
}

