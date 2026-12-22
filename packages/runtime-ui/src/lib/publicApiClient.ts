import {browserAccountServerOrigin,browserAccountServerHeaders,accountServerFetch} from '../config/browserAccountServer';
import { resolvePublicAccountOrigin } from '../config/publicAccountOrigin';
import { createPublicApiClient } from '@aglit-ai/public-api-client';

import { getRemotePublicApiAuthHeaders } from '../config/api';

const resolvePublicApiBaseUrl = (): string => {
  if (typeof window !== 'undefined' && typeof window.location?.origin === 'string') {
    return resolvePublicAccountOrigin(window.location.origin);
  }
  return '';
};

/** Reason text for a failure log: HTTP status, route and error code when the failure carries them. */
export const describeFailure = (failure: unknown): string => {
  const detail = (failure ?? {}) as { message?: unknown; status?: unknown; code?: unknown; path?: unknown };
  return [
    typeof detail.status === 'number' ? `HTTP ${detail.status}` : '',
    typeof detail.path === 'string' ? detail.path : '',
    typeof detail.code === 'string' ? `(${detail.code})` : '',
    typeof detail.message === 'string' && detail.message ? detail.message : String(failure),
  ].filter(Boolean).join(' ');
};

const requestRoute = (input: RequestInfo | URL): string => {
  try { return new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).pathname; }
  catch { return 'unknown'; }
};

/** One console line per failed account request: route, status and error code. Never bodies or query values. */
const logFailedRequests = (send: typeof fetch): typeof fetch => async (input, init) => {
  const method = init?.method ?? 'GET';
  let response: Response;
  try { response = await send(input, init); }
  catch (failure) {
    if (!init?.signal?.aborted)
      console.warn(`[public-api] ${method} ${requestRoute(input)} failed: ${failure instanceof Error ? failure.message : String(failure)}`);
    throw failure;
  }
  if (!response.ok) {
    const line = `[public-api] ${method} ${requestRoute(input)} failed: HTTP ${response.status}`;
    void response.clone().json()
      .then((payload: { code?: unknown } | null) => typeof payload?.code === 'string' ? ` code=${payload.code.slice(0, 80)}` : '', () => '')
      .then(code => console.warn(line + code));
  }
  return response;
};

export const createDesktopPublicApiClient = (openPasskeyPage?: (url: string) => Promise<void>) => {
 const baseUrl=resolvePublicApiBaseUrl(),selected=browserAccountServerOrigin();
 return createPublicApiClient({baseUrl,credentials:selected?'omit':'include',openPasskeyPage,
   fetch:logFailedRequests(selected?accountServerFetch(selected):(input,init)=>fetch(input,init)),
   resolveHeaders:()=>selected?browserAccountServerHeaders(selected):getRemotePublicApiAuthHeaders(),
 });
};
