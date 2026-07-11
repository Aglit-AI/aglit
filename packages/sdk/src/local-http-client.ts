import fs from 'fs';
import type { paths as DesktopPaths } from '@aglit-ai/types/generated/desktop-api-types';
import { createDesktopClient, type ClientResult } from './desktop-client';
import type { FetchLike } from './http';
import { resolveLocalSdkConfigPath } from './ipc-client';

type LocalSdkRequest = {
  method: string;
  path: string;
  body?: unknown;
  params?: Record<string, string>;
  headers?: Record<string, string>;
};

type LowercaseHttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';
type OperationFor<
  Paths extends Record<string, any>,
  P extends keyof Paths & string,
  M extends LowercaseHttpMethod,
> = M extends keyof Paths[P] ? Paths[P][M] : never;
type PathParamsFor<Op> = Op extends { parameters: { path: infer Params } } ? Params : never;
type QueryParamsFor<Op> = Op extends { parameters: { query?: infer Params } } ? Params : never;
type RequestBodyFor<Op> = Op extends {
  requestBody: { content: { 'application/json': infer Body } };
}
  ? Body
  : never;
type JsonOkResponseFor<Op> = Op extends {
  responses: { 200: { content: { 'application/json': infer R } } };
}
  ? R
  : Op extends { responses: { 201: { content: { 'application/json': infer R } } } }
    ? R
    : Op extends { responses: { 202: { content: { 'application/json': infer R } } } }
      ? R
      : Op extends { responses: { 204: any } }
        ? null
        : unknown;

export type LocalHttpClientOptions = {
  configPath?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
};

export type LocalHttpClientRequestOptions<Op> = {
  params?: {
    path?: PathParamsFor<Op>;
    query?: QueryParamsFor<Op>;
  };
  body?: RequestBodyFor<Op>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

const DEFAULT_TIMEOUT_MS = 2147483647;
const SDK_HTTP_AUTH_HEADER = 'x-aglit-sdk-authorization';

const normalizeHttpBaseUrl = (raw: string): string | null => {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    const hostname = url.hostname.toLowerCase();
    const isLocal =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]';
    if (!isLocal && process.env.AGLIT_SDK_ALLOW_NONLOCAL_HTTP_FALLBACK !== '1') {
      return null;
    }
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
};

const resolveConfiguredHttpBaseUrls = (): string[] => {
  const urls: string[] = [];
  const add = (raw: string | undefined) => {
    if (!raw) {
      return;
    }
    const normalized = normalizeHttpBaseUrl(raw);
    if (normalized && !urls.includes(normalized)) {
      urls.push(normalized);
    }
  };

  add(process.env.AGLIT_SDK_HTTP_BASE_URL);
  const supervisorPort = process.env.AGLIT_RUNTIME_SUPERVISOR_PORT?.trim();
  if (supervisorPort && /^\d+$/.test(supervisorPort)) {
    add(`http://127.0.0.1:${supervisorPort}`);
  }
  const remoteAccessPort = process.env.REMOTE_ACCESS_SERVER_PORT?.trim();
  if (remoteAccessPort && /^\d+$/.test(remoteAccessPort)) {
    add(`http://127.0.0.1:${remoteAccessPort}`);
  }
  const explicitPort = (process.env.SERVER_PORT || process.env.PORT || '').trim();
  if (explicitPort && /^\d+$/.test(explicitPort)) {
    add(`http://127.0.0.1:${explicitPort}`);
  }
  return urls;
};

const resolveHttpFallbackBaseUrls = (): string[] => {
  const urls = resolveConfiguredHttpBaseUrls();
  const add = (raw: string | undefined) => {
    if (!raw) {
      return;
    }
    const normalized = normalizeHttpBaseUrl(raw);
    if (normalized && !urls.includes(normalized)) {
      urls.push(normalized);
    }
  };

  for (const port of ['49118', '49117', '49218', '49217']) {
    add(`http://127.0.0.1:${port}`);
  }
  return urls;
};

const resolveHttpAuthToken = (configPath?: string): string | null => {
  try {
    const raw = fs.readFileSync(resolveLocalSdkConfigPath(configPath), 'utf8');
    const parsed = JSON.parse(raw) as { token?: string };
    const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
    return token || null;
  } catch {
    return null;
  }
};

export async function callLocalSdkHttp(
  request: LocalSdkRequest,
  options: LocalHttpClientOptions = {}
): Promise<unknown> {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const authToken = resolveHttpAuthToken(options.configPath);
  const baseUrls = resolveHttpFallbackBaseUrls();
  if (baseUrls.length === 0) {
    throw new Error('Local SDK HTTP transport has no candidate base URLs.');
  }

  let lastError: unknown;
  for (const baseUrl of baseUrls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}${request.path}`, {
        method: request.method,
        headers: {
          'content-type': 'application/json',
          ...(authToken ? { [SDK_HTTP_AUTH_HEADER]: authToken } : {}),
          ...(request.headers ?? {}),
        },
        body: request.body === undefined ? undefined : JSON.stringify(request.body),
        signal: controller.signal,
      });
      const text = await response.text();
      const parsed = text ? JSON.parse(text) : null;
      if (!response.ok) {
        throw new Error(
          `Local SDK HTTP transport failed with HTTP ${response.status}: ${
            typeof parsed?.message === 'string' ? parsed.message : text
          }`
        );
      }
      return parsed;
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Local SDK HTTP transport failed: ${String(lastError)}`);
}

const normalizeHeaders = (value?: HeadersInit): Record<string, string> => {
  if (!value) {
    return {};
  }
  if (Array.isArray(value)) {
    return value.reduce<Record<string, string>>((acc, [key, val]) => {
      acc[key.toLowerCase()] = String(val);
      return acc;
    }, {});
  }
  if (value instanceof Headers) {
    const record: Record<string, string> = {};
    value.forEach((val, key) => {
      record[key.toLowerCase()] = val;
    });
    return record;
  }
  return Object.keys(value).reduce<Record<string, string>>((acc, key) => {
    acc[key.toLowerCase()] = String((value as Record<string, string>)[key]);
    return acc;
  }, {});
};

const parseRequestBody = async (
  body: BodyInit | null | undefined,
  headers: Record<string, string>
): Promise<unknown> => {
  if (body === undefined || body === null) {
    return undefined;
  }
  if (typeof body === 'string') {
    const contentType = headers['content-type'] ?? '';
    if (contentType.includes('application/json')) {
      return JSON.parse(body);
    }
    return body;
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body).toString('base64');
  }
  return body;
};

const buildResponse = (payload: unknown, status = 200): Response => {
  const body = payload === undefined ? '' : JSON.stringify(payload);
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  });
};

export const createLocalHttpFetch = (options?: LocalHttpClientOptions): FetchLike => {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? new URL(input) : new URL(input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = normalizeHeaders(init?.headers);
    const requestBody = await parseRequestBody(init?.body ?? undefined, headers);
    const result = await callLocalSdkHttp(
      {
        method,
        path: `${url.pathname}${url.search}`,
        body: requestBody,
        headers,
      },
      options
    );
    return buildResponse(result, 200);
  };
};

export function createLocalHttpClient(options?: LocalHttpClientOptions) {
  const fetchImpl = createLocalHttpFetch(options);
  const baseUrl = 'http://localhost';
  const desktop = createDesktopClient({ baseUrl, fetch: fetchImpl });
  return {
    GET: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: LocalHttpClientRequestOptions<OperationFor<DesktopPaths, P, 'get'>>
    ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'get'>>>> =>
      desktop.GET(path, options),
    POST: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: LocalHttpClientRequestOptions<OperationFor<DesktopPaths, P, 'post'>>
    ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'post'>>>> =>
      desktop.POST(path, options),
    PUT: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: LocalHttpClientRequestOptions<OperationFor<DesktopPaths, P, 'put'>>
    ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'put'>>>> =>
      desktop.PUT(path, options),
    PATCH: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: LocalHttpClientRequestOptions<OperationFor<DesktopPaths, P, 'patch'>>
    ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'patch'>>>> =>
      desktop.PATCH(path, options),
    DELETE: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: LocalHttpClientRequestOptions<OperationFor<DesktopPaths, P, 'delete'>>
    ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'delete'>>>> =>
      desktop.DELETE(path, options),
  };
}
