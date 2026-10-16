import type { IncomingMessage } from 'http';
import { RUNTIME_API_ROUTE_DEFS, matchRoute } from '@aglit-ai/types';

import { hasValidLocalSdkHttpAuthorization, markAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';

/** The HTTP upgrade bypasses Express. Apply its existing private SDK boundary to the original request. */
export function admitLocalSdkVoiceUpgrade(request: IncomingMessage): 101 | 400 | 401 {
  if (!hasValidLocalSdkHttpAuthorization(request.headers)) return 401;
  let target: URL;
  try { target = new URL(request.url ?? '', 'http://local-voice.invalid'); }
  catch { return 400; }
  const route = matchRoute(request.method ?? '', target.pathname);
  const definition = RUNTIME_API_ROUTE_DEFS.connectVoiceWebSocket;
  if (target.origin !== 'http://local-voice.invalid' || target.hash ||
      route?.operationId !== 'connectVoiceWebSocket' || definition.method !== 'GET' ||
      !definition.security.includes('localSdk') || definition.rejectUnknownQuery !== true) return 400;
  for (const [key, value] of target.searchParams) {
    if (!(definition.queryParams as readonly string[]).includes(key) || target.searchParams.getAll(key).length !== 1 ||
        !/^[A-Za-z0-9._:-]{1,256}$/.test(value)) return 400;
    if (key === 'acceptedAudioInput' &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) return 400;
  }
  // Neither a routing selector nor an accepted-audio ticket can install this receipt.
  markAuthenticatedLocalSdkRequest(request);
  return 101;
}
