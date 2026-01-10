import type { ChatApiEndpointType } from './generated/chat-api-types';
import {
  CHAT_API_ENDPOINTS,
  buildChatApiPath,
  type RemoteAccessContext,
  type RouteParams,
} from './generated/chat-api-types';

export interface ChatApiUrlOptions<K extends ChatApiEndpointType> {
  baseUrl: string;
  endpoint: K;
  params: RouteParams[K];
  query?: Record<string, string | number | boolean | null | undefined>;
  context?: RemoteAccessContext;
}

export interface ChatApiRequestOptions<K extends ChatApiEndpointType>
  extends ChatApiUrlOptions<K> {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal | null;
  credentials?: 'omit' | 'same-origin' | 'include';
}

export function buildChatApiUrl<K extends ChatApiEndpointType>(
  options: ChatApiUrlOptions<K>
): string {
  const { baseUrl, endpoint, params, query, context } = options;
  const path = buildChatApiPath(endpoint, params, context);
  const url = new URL(path, baseUrl);

  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      url.searchParams.set(key, String(value));
    }
  }

  return url.toString();
}

export async function requestChatApi<K extends ChatApiEndpointType>(
  options: ChatApiRequestOptions<K>
): Promise<Response> {
  const { endpoint, method, headers, body } = options;
  const url = buildChatApiUrl(options);
  const requestMethod = method ?? CHAT_API_ENDPOINTS[endpoint]?.method ?? 'GET';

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
