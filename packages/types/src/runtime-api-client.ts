import type { RuntimeApiEndpointType } from './generated/runtime-api-types';
import {
  RUNTIME_API_ENDPOINTS,
  buildRuntimeApiPath,
  type RemoteAccessContext,
  type RouteParams,
} from './generated/runtime-api-types';

export interface RuntimeApiUrlOptions<K extends RuntimeApiEndpointType> {
  baseUrl: string;
  endpoint: K;
  params: RouteParams[K];
  query?: Record<string, string | number | boolean | null | undefined>;
  context?: RemoteAccessContext | 'base';
}

export interface RuntimeApiRequestOptions<
  K extends RuntimeApiEndpointType,
> extends RuntimeApiUrlOptions<K> {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal | null;
  credentials?: 'omit' | 'same-origin' | 'include';
}

export function buildRuntimeApiUrl<K extends RuntimeApiEndpointType>(
  options: RuntimeApiUrlOptions<K>
): string {
  const { baseUrl, endpoint, params, query, context } = options;
  const path = buildRuntimeApiPath(endpoint, params, context === 'base' ? undefined : context);
  const url = new URL(path, baseUrl);

  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }

  return url.toString();
}

export async function requestRuntimeApi<K extends RuntimeApiEndpointType>(
  options: RuntimeApiRequestOptions<K>
): Promise<Response> {
  const { endpoint, method, headers, body } = options;
  const url = buildRuntimeApiUrl(options);
  const requestMethod = method ?? RUNTIME_API_ENDPOINTS[endpoint]?.method ?? 'GET';

  return fetch(url, {
    method: requestMethod,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(headers ?? {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.credentials ? { credentials: options.credentials } : {}),
  });
}
