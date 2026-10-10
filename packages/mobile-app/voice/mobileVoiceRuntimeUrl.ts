import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import type { MobileVoiceScope } from './mobileRealtimeVoiceController';

/** Keep native Voice requests on the authenticated chat's explicit remote scope. */
export const createMobileVoiceRuntimeUrl =
  (resolveBaseUrl: (deviceId: string) => string) =>
  (
    scope: MobileVoiceScope,
    endpoint: typeof RuntimeApiEndpoint.GET_CHAT | typeof RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC,
    _params: Record<string, string>,
    query: Record<string, string | number | boolean>
  ): string => {
    const client = createRuntimeApiClient({
      baseUrl: resolveBaseUrl(scope.deviceId),
      context: 'remote',
    });
    return endpoint === RuntimeApiEndpoint.GET_CHAT
      ? client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId: scope.sessionId }, { query })
      : client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, { query });
  };
