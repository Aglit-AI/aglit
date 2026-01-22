import type { paths as DesktopPaths } from '@aglit-ai/types/generated/desktop-api-types';
import { type FetchLike } from './http';
type LowercaseHttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';
type OperationFor<
  Paths extends Record<string, any>,
  P extends keyof Paths & string,
  M extends LowercaseHttpMethod,
> = M extends keyof Paths[P] ? Paths[P][M] : never;
type PathParamsFor<Op> = Op extends {
  parameters: {
    path: infer Params;
  };
}
  ? Params
  : never;
type QueryParamsFor<Op> = Op extends {
  parameters: {
    query?: infer Params;
  };
}
  ? Params
  : never;
type RequestBodyFor<Op> = Op extends {
  requestBody: {
    content: {
      'application/json': infer Body;
    };
  };
}
  ? Body
  : never;
type JsonOkResponseFor<Op> = Op extends {
  responses: {
    200: {
      content: {
        'application/json': infer R;
      };
    };
  };
}
  ? R
  : Op extends {
        responses: {
          201: {
            content: {
              'application/json': infer R;
            };
          };
        };
      }
    ? R
    : Op extends {
          responses: {
            202: {
              content: {
                'application/json': infer R;
              };
            };
          };
        }
      ? R
      : Op extends {
            responses: {
              204: any;
            };
          }
        ? null
        : unknown;
export type ClientResult<T> = {
  data: T | null;
  response: Response;
};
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
export declare function createDesktopClient(params: {
  baseUrl: string;
  fetch?: FetchLike;
  headers?: Record<string, string>;
}): {
  GET: <P extends keyof DesktopPaths & string>(
    path: P,
    options?: ClientRequestOptions<OperationFor<DesktopPaths, P, 'get'>>
  ) => Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'get'>>>>;
  POST: <P extends keyof DesktopPaths & string>(
    path: P,
    options?: ClientRequestOptions<OperationFor<DesktopPaths, P, 'post'>>
  ) => Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'post'>>>>;
  PUT: <P extends keyof DesktopPaths & string>(
    path: P,
    options?: ClientRequestOptions<OperationFor<DesktopPaths, P, 'put'>>
  ) => Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'put'>>>>;
  PATCH: <P extends keyof DesktopPaths & string>(
    path: P,
    options?: ClientRequestOptions<OperationFor<DesktopPaths, P, 'patch'>>
  ) => Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'patch'>>>>;
  DELETE: <P extends keyof DesktopPaths & string>(
    path: P,
    options?: ClientRequestOptions<OperationFor<DesktopPaths, P, 'delete'>>
  ) => Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'delete'>>>>;
};
export type { FetchLike };
