import type { paths as DesktopPaths } from '@aglit-ai/types/generated/desktop-api-types';
import { type FetchLike } from './http';
import { type ClientResult } from './desktop-client';
type IpcEnvelope = {
  id: string;
  request: {
    method: string;
    path: string;
    body?: unknown;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  };
};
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
export type LocalClientRequestOptions<Op> = {
  params?: {
    path?: PathParamsFor<Op>;
    query?: QueryParamsFor<Op>;
  };
  body?: RequestBodyFor<Op>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};
export type LocalSdkClient = ReturnType<typeof createLocalClient>;
type IpcClientOptions = {
  configPath?: string;
  timeoutMs?: number;
};
export declare const createIpcFetch: (options?: IpcClientOptions) => FetchLike;
export declare const closeLocalSdkIpcConnections: () => void;
export declare function callLocalSdkIpc(
  request: IpcEnvelope['request'],
  options?: IpcClientOptions
): Promise<unknown>;
export declare function createLocalClient(options?: IpcClientOptions): {
  GET: <P extends keyof DesktopPaths & string>(
    path: P,
    options?: LocalClientRequestOptions<OperationFor<DesktopPaths, P, 'get'>>
  ) => Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'get'>>>>;
  POST: <P extends keyof DesktopPaths & string>(
    path: P,
    options?: LocalClientRequestOptions<OperationFor<DesktopPaths, P, 'post'>>
  ) => Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'post'>>>>;
  PUT: <P extends keyof DesktopPaths & string>(
    path: P,
    options?: LocalClientRequestOptions<OperationFor<DesktopPaths, P, 'put'>>
  ) => Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'put'>>>>;
  PATCH: <P extends keyof DesktopPaths & string>(
    path: P,
    options?: LocalClientRequestOptions<OperationFor<DesktopPaths, P, 'patch'>>
  ) => Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'patch'>>>>;
  DELETE: <P extends keyof DesktopPaths & string>(
    path: P,
    options?: LocalClientRequestOptions<OperationFor<DesktopPaths, P, 'delete'>>
  ) => Promise<ClientResult<JsonOkResponseFor<OperationFor<DesktopPaths, P, 'delete'>>>>;
};
export declare const resolveLocalSdkConfigPath: (override?: string) => string;
export {};
