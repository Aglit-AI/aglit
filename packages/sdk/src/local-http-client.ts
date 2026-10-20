import fs from 'fs';
import path from 'path';
import type { paths as DesktopPaths } from '@aglit-ai/types/generated/desktop-api-types';
import { Agent, type Dispatcher } from 'undici';
import { createDesktopClient, type ClientResult } from './desktop-client';
import type { FetchLike } from './http';
import { resolveLocalSdkConfigPath } from './ipc-client';

type LocalSdkRequest = {
  method: string;
  path: string;
  body?: unknown;
  params?: Record<string, string>;
  headers?: Record<string, string>;
  signal?: AbortSignal | null;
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
  dispatcher?: Dispatcher;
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
// Tool approvals deliberately keep this request headerless until the user resolves the exact
// pending call. Node's global fetch dispatcher otherwise applies its own response-header timeout
// underneath DEFAULT_TIMEOUT_MS and turns a healthy approval wait into a generic `fetch failed`.
const LONG_LIVED_LOCAL_HTTP_DISPATCHER = new Agent({
  headersTimeout: 0,
  bodyTimeout: 0,
});
export class LocalSdkHttpResponseError extends Error {
  readonly httpResponseReceived = true;
  constructor(
    readonly httpStatus: number,
    message: string
  ) {
    super(message);
    this.name = 'LocalSdkHttpResponseError';
  }
}

const SDK_HTTP_AUTH_HEADER = 'x-aglit-sdk-authorization';
const IDEMPOTENT_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const READ_ONLY_BROWSER_TOOL_ACTIONS = new Set([
  'list',
  'view',
  'query_dom',
  'list_windows',
  'list_tabs',
  'list_history',
  'view_logs',
  'view_assets',
  'check_download_progress',
]);
const READ_ONLY_DESKTOP_TOOL_ACTIONS = new Set([
  'list',
  'view',
  'screenshot',
  'get_menu',
  'get_displays',
  'accessibility',
  'get_cursor_position',
  'list_apps',
  'resolve_app',
]);

const isReadOnlyToolExecutionRequest = (request: LocalSdkRequest): boolean => {
  if (request.method.toUpperCase() !== 'POST' || !/\/tools\/execute(?:\?|$)/.test(request.path)) {
    return false;
  }
  if (!request.body || typeof request.body !== 'object') {
    return false;
  }
  const params = (request.body as Record<string, unknown>).params;
  if (!params || typeof params !== 'object') {
    return false;
  }
  const paramsRecord = params as Record<string, unknown>;
  const toolName = typeof paramsRecord.name === 'string' ? paramsRecord.name : '';
  const args = paramsRecord.arguments;
  const action =
    args && typeof args === 'object' && typeof (args as Record<string, unknown>).action === 'string'
      ? ((args as Record<string, unknown>).action as string)
      : '';
  return (
    (toolName === 'p1_browser' && READ_ONLY_BROWSER_TOOL_ACTIONS.has(action)) ||
    (toolName === 'p1_desktop' && READ_ONLY_DESKTOP_TOOL_ACTIONS.has(action))
  );
};

const isAbortError = (error: unknown): boolean =>
  error instanceof Error && error.name === 'AbortError';

const isSafePreDispatchConnectionError = (error: unknown): boolean => {
  const cause =
    error && typeof error === 'object' && 'cause' in error
      ? (error as { cause?: unknown }).cause
      : undefined;
  const code =
    cause && typeof cause === 'object' && 'code' in cause
      ? (cause as { code?: unknown }).code
      : undefined;
  return code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN';
};

const isRouterLevelNotFound = (status: number, payload: unknown): boolean => {
  if (status !== 404 || !payload || typeof payload !== 'object') {
    return false;
  }
  const record = payload as Record<string, unknown>;
  return (
    (record.error === 'not_found' &&
      typeof record.message === 'string' &&
      record.message.startsWith('Route not found:')) ||
    // A generation's remote-access server deliberately rejects localhost-only SDK routes before
    // dispatch. This is safe to continue past just like BaseRouter's route-level 404; otherwise
    // a stale REMOTE_ACCESS_SERVER_PORT prevents the client from reaching the stable supervisor.
    (status === 404 &&
      record.message === 'This endpoint is not available on the remote access server')
  );
};

const isPreDispatchToolAgentNotFound = (
  request: LocalSdkRequest,
  status: number,
  payload: unknown
): boolean => {
  if (
    request.method.toUpperCase() !== 'POST' ||
    status !== 404 ||
    !/^\/agents\/[^/]+(?:\/[^/]+)?\/tools\/execute(?:\?|$)/.test(request.path) ||
    !payload ||
    typeof payload !== 'object'
  ) {
    return false;
  }

  const error = (payload as Record<string, unknown>).error;
  if (!error || typeof error !== 'object') {
    return false;
  }
  const errorRecord = error as Record<string, unknown>;
  return (
    errorRecord.code === -32001 &&
    typeof errorRecord.message === 'string' &&
    /^Agent(?: version .+)? not found$/.test(errorRecord.message)
  );
};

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

const readPublishedHttpBaseUrl = (configPath?: string): string | null => {
  try {
    const raw = fs.readFileSync(resolveLocalSdkConfigPath(configPath), 'utf8');
    const parsed = JSON.parse(raw) as { httpBaseUrl?: unknown };
    return typeof parsed.httpBaseUrl === 'string' ? parsed.httpBaseUrl : null;
  } catch {
    return null;
  }
};

const resolveConfiguredHttpBaseUrls = (configPath?: string): string[] => {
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

  // sdk-ipc.json is republished by the owning runtime. Prefer that current endpoint over an
  // environment value captured by a long-lived MCP process before a dev/runtime transition.
  add(readPublishedHttpBaseUrl(configPath) ?? undefined);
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

const resolveHttpFallbackBaseUrls = (configPath?: string): string[] => {
  // An explicit profile selects one runtime, including when that runtime denies a request.
  // Its credentials must never be sent to an inherited production or other Dev origin.
  if (configPath !== undefined) {
    if (typeof configPath !== 'string' || !configPath.trim()) {
      throw new Error('Explicit local SDK selection requires a nonempty configuration path');
    }
    const published = readPublishedHttpBaseUrl(configPath);
    const url = typeof published === 'string' ? normalizeHttpBaseUrl(published) : null;
    if (!url) throw new Error('Selected localhost SDK configuration requires a valid HTTP endpoint');
    return [url];
  }
  // Deployment probes use a private config so an unhealthy candidate cannot pass by
  // reaching the previous active runtime through an environment or implicit fallback.
  let pinned: { httpFallbackDisabled?: unknown; httpBaseUrl?: unknown } | undefined;
  try {
    pinned = JSON.parse(fs.readFileSync(resolveLocalSdkConfigPath(configPath), 'utf8'));
  } catch {
    // Normal runtime configuration retains its existing discovery behavior.
  }
  if (pinned?.httpFallbackDisabled === true) {
    const url =
      typeof pinned.httpBaseUrl === 'string' ? normalizeHttpBaseUrl(pinned.httpBaseUrl) : null;
    if (!url) throw new Error('Pinned localhost SDK configuration requires a valid HTTP endpoint');
    return [url];
  }
  const urls = resolveConfiguredHttpBaseUrls(configPath);
  // An unavailable selected runtime must fail, not pass a probe or execute a tool against
  // the implicit packaged runtime, whose data and ownership can be different.
  if (urls.length > 0) return urls;
  const add = (raw: string | undefined) => {
    if (!raw) {
      return;
    }
    const normalized = normalizeHttpBaseUrl(raw);
    if (normalized && !urls.includes(normalized)) {
      urls.push(normalized);
    }
  };

  // The stable supervisor is the only implicit localhost target. Generation ports are ephemeral,
  // and the legacy canonical ports can still belong to a draining runtime after promotion. A
  // caller that deliberately needs a generation endpoint must provide it explicitly; otherwise a
  // transient supervisor auth/route miss could execute a mutating request once against stale code.
  add('http://127.0.0.1:49118');
  return urls;
};

const readHttpAuthToken = (tokenPath: string): string | null => {
  try {
    const raw = fs.readFileSync(tokenPath, 'utf8');
    const parsed = JSON.parse(raw) as { token?: string };
    const token = typeof parsed?.token === 'string' ? parsed.token.trim() : '';
    return token || null;
  } catch {
    return null;
  }
};

const resolveHttpAuthTokens = (configPath?: string): string[] => {
  const sdkConfigPath = resolveLocalSdkConfigPath(configPath);
  const candidates = [
    // The stable runtime supervisor rotates independently from the active generation socket.
    // Prefer its credential for stable localhost HTTP, then retain the generation credential
    // for direct generation endpoints during promotion and recovery.
    readHttpAuthToken(path.join(path.dirname(sdkConfigPath), 'sdk-token.json')),
    readHttpAuthToken(sdkConfigPath),
  ];
  return candidates.filter((token, index): token is string => {
    return Boolean(token) && candidates.indexOf(token) === index;
  });
};

export async function callLocalSdkHttp(
  request: LocalSdkRequest,
  options: LocalHttpClientOptions = {}
): Promise<unknown> {
  const fetchImpl = options.fetch ?? fetch;
  const dispatcher = options.dispatcher ?? LONG_LIVED_LOCAL_HTTP_DISPATCHER;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const baseUrls = resolveHttpFallbackBaseUrls(options.configPath);
  const authTokens = resolveHttpAuthTokens(options.configPath);
  const authCandidates: Array<string | null> = authTokens.length > 0 ? authTokens : [null];
  if (baseUrls.length === 0) {
    throw new Error('Local SDK HTTP transport has no candidate base URLs.');
  }

  let lastError: unknown;
  let transportError: unknown;
  const method = request.method.toUpperCase();
  request.signal?.throwIfAborted();
  const isIdempotent = IDEMPOTENT_HTTP_METHODS.has(method);
  const isReplaySafe = isIdempotent || isReadOnlyToolExecutionRequest(request);
  for (const baseUrl of baseUrls) {
    for (const authToken of authCandidates) {
      const controller = new AbortController();
      const abortFromCaller = () => controller.abort(request.signal?.reason);
      request.signal?.addEventListener('abort', abortFromCaller, { once: true });
      if (request.signal?.aborted) abortFromCaller();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const requestInit: RequestInit & { dispatcher?: Dispatcher } = {
          method: request.method,
          headers: {
            'content-type': 'application/json',
            ...(authToken ? { [SDK_HTTP_AUTH_HEADER]: authToken } : {}),
            ...(request.headers ?? {}),
          },
          body: request.body === undefined ? undefined : JSON.stringify(request.body),
          signal: controller.signal,
          // Custom fetch implementations used by consumers and tests may not be Undici-backed.
          // Only pass the dispatcher to the native fetch unless the caller supplied one explicitly.
          ...(!options.fetch || options.dispatcher ? { dispatcher } : {}),
        };
        const response = await fetchImpl(`${baseUrl}${request.path}`, requestInit);
        const text = await response.text();
        const parsed = text
          ? (() => {
              try {
                return JSON.parse(text);
              } catch (error) {
                // Gateways may return HTML/plain text. Preserve their HTTP status
                // instead of misreporting a JSON parser failure.
                if (response.ok) throw error;
                return null;
              }
            })()
          : null;
        if (!response.ok) {
          const responseError = new LocalSdkHttpResponseError(
            response.status,
            `Local SDK HTTP transport failed with HTTP ${response.status}: ${
              typeof parsed?.message === 'string' ? parsed.message : text
            }`
          );
          // Authentication rejection, BaseRouter's route-level 404, and the agent resolver's
          // JSON-RPC -32001 are definitive proof the tool handler did not execute. Trying the
          // next local credential/runtime is therefore safe even for POST requests. The agent
          // case keeps active MCP sessions alive while managed deploy generations rotate.
          // Any other HTTP response may have come from the handler and must not
          // be replayed against another port.
          if (
            response.status === 401 ||
            response.status === 403 ||
            isRouterLevelNotFound(response.status, parsed) ||
            isPreDispatchToolAgentNotFound(request, response.status, parsed) ||
            (isReplaySafe && response.status >= 502 && response.status <= 504)
          ) {
            lastError = responseError;
            continue;
          }
          throw responseError;
        }
        return parsed;
      } catch (error) {
        request.signal?.throwIfAborted();
        lastError = error;
        if (error && typeof error === 'object' && 'httpResponseReceived' in error) {
          throw error;
        }
        // A response from a later, stale credential must not hide the fact that an earlier
        // credential reached the selected runtime and timed out or lost its connection. Keep
        // the transport failure as the diagnostic source of truth if every fallback fails.
        transportError ??= error;
        // A mutating request that timed out or lost its connection may already
        // have been accepted. Replaying it against fallback localhost ports can
        // duplicate chat messages, tasks, approvals, and notifications.
        if (!isReplaySafe && (isAbortError(error) || !isSafePreDispatchConnectionError(error))) {
          throw error;
        }
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener('abort', abortFromCaller);
      }
    }
  }

  const finalError = transportError ?? lastError;
  throw finalError instanceof Error
    ? finalError
    : new Error(`Local SDK HTTP transport failed: ${String(finalError)}`);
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
        signal: init?.signal,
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

/** Capability checked by deployment probes before they trust pinned config metadata. */
export const LOCAL_SDK_HTTP_PINNED_CONFIG_VERSION = 1;
