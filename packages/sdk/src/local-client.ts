import type { paths as DesktopPaths } from '@aglit-ai/types/generated/desktop-api-types';
import { createDesktopClient, type ClientResult } from './desktop-client';
import { type FetchLike } from './http';
import { callLocalSdkHttp } from './local-http-client';
import { callLocalSdkIpc } from './ipc-client';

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

export type LocalClientRequestOptions<Op> = {
  params?: {
    path?: PathParamsFor<Op>;
    query?: QueryParamsFor<Op>;
  };
  body?: RequestBodyFor<Op>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

export type LocalSdkClientOptions = {
  configPath?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
};

const useHttpTransport = (): boolean => {
  const raw = `${process.env.AGLIT_SDK_TRANSPORT ?? ''}`.trim().toLowerCase();
  return !raw || raw === 'http' || raw === 'localhost-http' || raw === 'local-http';
};

const useIpcTransport = (): boolean => {
  const raw = `${process.env.AGLIT_SDK_TRANSPORT ?? ''}`.trim().toLowerCase();
  return raw === 'ipc' || raw === 'unix' || raw === 'xpc' || raw === 'socket';
};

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

export async function callLocalSdk(
  request: {
    method: string;
    path: string;
    body?: unknown;
    params?: Record<string, string>;
    headers?: Record<string, string>;
    signal?: AbortSignal | null;
  },
  options?: LocalSdkClientOptions
): Promise<unknown> {
  if (useHttpTransport()) {
    return await callLocalSdkHttp(request, {
      configPath: options?.configPath,
      timeoutMs: options?.timeoutMs,
      fetch: options?.fetch,
    });
  }
  if (!useIpcTransport()) {
    throw new Error(
      `Unsupported AGLIT_SDK_TRANSPORT=${process.env.AGLIT_SDK_TRANSPORT}. Use http (default) or explicitly opt into ipc.`
    );
  }
  return await callLocalSdkIpc(request, options);
}

export const createLocalFetch = (options?: LocalSdkClientOptions): FetchLike => {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? new URL(input) : new URL(input.toString());
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = normalizeHeaders(init?.headers);
    const requestBody = await parseRequestBody(init?.body ?? undefined, headers);
    const result = await callLocalSdk(
      {
        method,
        path: `${url.pathname}${url.search}`,
        body: requestBody,
        headers,
        signal: init?.signal,
      },
      options
    );
    return buildResponse(result, 200);
  };
};

export function createLocalClient(options?: LocalSdkClientOptions) {
  const fetchImpl = createLocalFetch(options);
  const baseUrl = 'http://localhost';
  const desktop = createDesktopClient({ baseUrl, fetch: fetchImpl });
  return {
    GET: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: LocalClientRequestOptions<OperationFor<DesktopPaths, P, 'get'>>
    ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'get'>>>> =>
      desktop.GET(path, options),
    POST: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: LocalClientRequestOptions<OperationFor<DesktopPaths, P, 'post'>>
    ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'post'>>>> =>
      desktop.POST(path, options),
    PUT: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: LocalClientRequestOptions<OperationFor<DesktopPaths, P, 'put'>>
    ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'put'>>>> =>
      desktop.PUT(path, options),
    PATCH: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: LocalClientRequestOptions<OperationFor<DesktopPaths, P, 'patch'>>
    ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'patch'>>>> =>
      desktop.PATCH(path, options),
    DELETE: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: LocalClientRequestOptions<OperationFor<DesktopPaths, P, 'delete'>>
    ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'delete'>>>> =>
      desktop.DELETE(path, options),
  };
}

export type LocalSdkClient = ReturnType<typeof createLocalClient>;
