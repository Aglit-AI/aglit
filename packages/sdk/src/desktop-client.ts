import type { paths as DesktopPaths } from '@aglit-ai/types/generated/desktop-api-types';

import { buildUrl, compilePath, HttpError, parseResponseBody, type FetchLike } from './http';

type LowercaseHttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

type OperationFor<
  Paths extends Record<string, any>,
  P extends keyof Paths & string,
  M extends LowercaseHttpMethod,
> = M extends keyof Paths[P] ? Paths[P][M] : never;

type PathParamsFor<Op> = Op extends { parameters: { path: infer Params } } ? Params : never;
type QueryParamsFor<Op> = Op extends { parameters: { query?: infer Params } } ? Params : never;
type RequestBodyFor<Op> = Op extends { requestBody: { content: { 'application/json': infer Body } } } ? Body : never;

type JsonOkResponseFor<Op> =
  Op extends { responses: { 200: { content: { 'application/json': infer R } } } }
    ? R
    : Op extends { responses: { 201: { content: { 'application/json': infer R } } } }
      ? R
      : Op extends { responses: { 202: { content: { 'application/json': infer R } } } }
        ? R
        : Op extends { responses: { 204: any } }
          ? null
          : unknown;

export type ClientResult<T> = { data: T | null; response: Response };

export type ClientRequestOptions<Op> = {
  params?: {
    path?: PathParamsFor<Op>;
    query?: QueryParamsFor<Op>;
  };
  body?: RequestBodyFor<Op>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

export type DesktopClient = ReturnType<typeof createDesktopClient>;

export function createDesktopClient(params: {
  baseUrl: string;
  fetch?: FetchLike;
  headers?: Record<string, string>;
}) {
  const fetchImpl: FetchLike = params.fetch ?? fetch;

  async function request<P extends keyof DesktopPaths & string, M extends LowercaseHttpMethod>(
    method: M,
    path: P,
    options?: ClientRequestOptions<OperationFor<DesktopPaths, P, M>>,
  ): Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, M>>>> {
    const compiledPath = compilePath(path, options?.params?.path as Record<string, unknown> | undefined);
    const url = buildUrl({
      baseUrl: params.baseUrl,
      path: compiledPath,
      query: options?.params?.query as Record<string, unknown> | undefined,
    });

    const headers: Record<string, string> = {
      ...(params.headers ?? {}),
      ...(options?.headers ?? {}),
    };

    let body: string | undefined;
    if (options && 'body' in options && options.body !== undefined) {
      headers['content-type'] = headers['content-type'] ?? 'application/json';
      body = JSON.stringify(options.body);
    }

    const response = await fetchImpl(url, {
      method: method.toUpperCase(),
      headers,
      body,
      signal: options?.signal,
    });

    const parsed = await parseResponseBody(response);

    if (!response.ok) {
      throw new HttpError({ status: response.status, statusText: response.statusText, url, body: parsed });
    }

    return { data: parsed as any, response };
  }

  return {
    GET: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: ClientRequestOptions<OperationFor<DesktopPaths, P, 'get'>>,
    ) => request('get', path, options as any),
    POST: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: ClientRequestOptions<OperationFor<DesktopPaths, P, 'post'>>,
    ) => request('post', path, options as any),
    PUT: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: ClientRequestOptions<OperationFor<DesktopPaths, P, 'put'>>,
    ) => request('put', path, options as any),
    PATCH: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: ClientRequestOptions<OperationFor<DesktopPaths, P, 'patch'>>,
    ) => request('patch', path, options as any),
    DELETE: <P extends keyof DesktopPaths & string>(
      path: P,
      options?: ClientRequestOptions<OperationFor<DesktopPaths, P, 'delete'>>,
    ) => request('delete', path, options as any),
  };
}

export type { FetchLike };
