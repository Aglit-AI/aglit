import type { ChatApiEndpointType } from './generated/chat-api-types';
import { type RemoteAccessContext, type RouteParams } from './generated/chat-api-types';
export interface ChatApiUrlOptions<K extends ChatApiEndpointType> {
  baseUrl: string;
  endpoint: K;
  params: RouteParams[K];
  query?: Record<string, string | number | boolean | null | undefined>;
  context?: RemoteAccessContext;
}
export interface ChatApiRequestOptions<K extends ChatApiEndpointType> extends ChatApiUrlOptions<K> {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal | null;
  credentials?: 'omit' | 'same-origin' | 'include';
}
export declare function buildChatApiUrl<K extends ChatApiEndpointType>(
  options: ChatApiUrlOptions<K>
): string;
export declare function requestChatApi<K extends ChatApiEndpointType>(
  options: ChatApiRequestOptions<K>
): Promise<Response>;
