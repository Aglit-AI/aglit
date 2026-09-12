import {
  createPublicApiClient,
  type PublicApiClient,
  PublicApiClientError,
  type PublicApiRouteInput,
} from '@aglit-ai/public-api-client';

import { getApiBaseUrl, getRemotePublicApiAuthHeaders } from '../../../config/api';
import type {
  CloudflareRealtimeClientBindings,
  CloudflareRealtimeDataChannel,
  CloudflareRealtimeScope,
  CloudflareRealtimeTrack,
} from './cloudflareRealtimeProtocol';
import {
  createCloudflareRealtimeSessionApi,
  type CloudflareRealtimeOrchestrationInvoker,
} from './cloudflareRealtimeSessionApi';

const ROUTES = {
  create:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions',
  session:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId',
  tracks:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/tracks',
  renegotiate:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/renegotiate',
  establishData:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/establish',
  dataChannels:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels',
  updateDataChannels:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/update',
  viewerSource:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/agents/:agentId/viewer-source',
} as const;

const dispatchPublicSessionAuthRequired = (reason: 'csrf_invalid' | 'public_session_expired') => {
  if (typeof window === 'undefined') {
    return;
  }
  window.dispatchEvent(
    new CustomEvent('remoteSessionAuthRequired', {
      detail: { source: 'cloudflare-realtime-public-api', reason },
    })
  );
};

const isInvalidCsrfPayload = (payload: unknown): boolean => {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const record = payload as Record<string, unknown>;
  const nestedError =
    record.error && typeof record.error === 'object'
      ? (record.error as Record<string, unknown>)
      : null;
  const code = record.code ?? record.reason ?? nestedError?.code ?? record.error;
  const message = record.message ?? nestedError?.message;
  return (
    code === 'csrf_invalid' ||
    (typeof message === 'string' && message.toLowerCase().includes('invalid csrf'))
  );
};

let publicAuthRepairPromise: Promise<Response | null> | null = null;
let publicAuthVerifiedAt = 0;
const PUBLIC_AUTH_FRESHNESS_MS = 30_000;
const PUBLIC_AUTH_REPAIR_TIMEOUT_MS = 5_000;

const repairPublicAuth = (requestUrl: string): Promise<Response | null> => {
  if (!publicAuthRepairPromise) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PUBLIC_AUTH_REPAIR_TIMEOUT_MS);
    publicAuthRepairPromise = fetch(new URL('/api/users/me', requestUrl), {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: { Accept: 'application/json', ...getRemotePublicApiAuthHeaders() },
      signal: controller.signal,
    })
      .catch(() => null)
      .finally(() => {
        clearTimeout(timeout);
        publicAuthRepairPromise = null;
      });
  }
  return publicAuthRepairPromise;
};

const verifyCurrentPublicAuth = async (requestUrl: string): Promise<void> => {
  // A present readable token can be stale after a WebView/browser restore. Verify it against the
  // HttpOnly session before creating a provider-side viewer so a rejected first mutation cannot
  // leave behind an orphan Realtime session. Bearer-only clients safely validate through the same
  // consolidated endpoint without creating a second authentication path.
  if (Date.now() - publicAuthVerifiedAt < PUBLIC_AUTH_FRESHNESS_MS) {
    return;
  }
  const response = await repairPublicAuth(requestUrl);
  if (response?.ok) {
    publicAuthVerifiedAt = Date.now();
  }
};

const invokeWithPublicAuthRecovery = async <T>(operation: () => Promise<T>): Promise<T> => {
  try {
    return await operation();
  } catch (error) {
    if (!(error instanceof PublicApiClientError)) {
      throw error;
    }
    const isExpiredPublicSession = error.status === 401;
    const isInvalidCsrf = error.status === 403 && isInvalidCsrfPayload(error.payload);
    if (!isExpiredPublicSession && !isInvalidCsrf) {
      throw error;
    }

    const repairResponse = await repairPublicAuth(error.url);
    if (repairResponse?.ok) {
      try {
        return await operation();
      } catch (replayError) {
        if (replayError instanceof PublicApiClientError) {
          if (replayError.status === 401) {
            dispatchPublicSessionAuthRequired('public_session_expired');
          } else if (replayError.status === 403 && isInvalidCsrfPayload(replayError.payload)) {
            dispatchPublicSessionAuthRequired('csrf_invalid');
          }
        }
        throw replayError;
      }
    }
    dispatchPublicSessionAuthRequired(
      isExpiredPublicSession || repairResponse?.status === 401
        ? 'public_session_expired'
        : 'csrf_invalid'
    );
    throw error;
  }
};

export const normalizeCloudflareRealtimePublicApiBaseUrl = (baseUrl: string): string => {
  try {
    const parsed = new URL(
      baseUrl,
      typeof window !== 'undefined' ? window.location.origin : 'https://app.aglit.ai'
    );
    if (parsed.pathname.startsWith('/remote-access/')) {
      return parsed.origin;
    }
  } catch {
    // Preserve the configured base when it is not URL-shaped.
  }
  return baseUrl;
};

type BrowserLocationLike = Pick<Location, 'hostname' | 'origin' | 'port' | 'protocol'>;

export const resolveCloudflareRealtimePublicApiTransportBaseUrl = (
  baseUrl: string,
  browserLocation: BrowserLocationLike | undefined = typeof window !== 'undefined'
    ? window.location
    : undefined
): string => {
  const normalizedBaseUrl = normalizeCloudflareRealtimePublicApiBaseUrl(baseUrl);
  if (
    !browserLocation ||
    !browserLocation.hostname.endsWith('.localhost') ||
    browserLocation.port !== '8788'
  ) {
    return normalizedBaseUrl;
  }
  try {
    if (new URL(normalizedBaseUrl, browserLocation.origin).origin !== browserLocation.origin) {
      return normalizedBaseUrl;
    }
  } catch {
    return normalizedBaseUrl;
  }

  // The local subdomain proxy and its long-lived chat SSE requests share an HTTP/1
  // browser connection pool. Realtime signaling must use the direct worker origin
  // so those streams cannot starve control-session creation. Production remains on
  // the same public origin and protocol path.
  return `${browserLocation.protocol}//localhost:8787`;
};

const normalizeDescription = (
  value: { sdp: string; type: 'answer' | 'offer' } | undefined
): RTCSessionDescriptionInit | undefined => value;

const toCloudflareDescription = (
  value: RTCSessionDescriptionInit
): { sdp: string; type: 'answer' | 'offer' } => {
  if (!value.sdp || (value.type !== 'answer' && value.type !== 'offer')) {
    throw new Error('Cloudflare Realtime requires a complete offer or answer description');
  }
  return { sdp: value.sdp, type: value.type };
};

const normalizeTracks = (
  tracks:
    | Array<{
        location: 'local' | 'remote';
        mid?: string;
        sessionId?: string;
        trackName?: string;
        kind?: string;
        errorCode?: string;
        errorDescription?: string;
      }>
    | undefined
): CloudflareRealtimeTrack[] =>
  (tracks ?? []).flatMap(track =>
    track.trackName
      ? [
          {
            location: track.location,
            errorCode: track.errorCode,
            errorDescription: track.errorDescription,
            mid: track.mid,
            sessionId: track.sessionId,
            trackName: track.trackName,
            kind: track.kind === 'audio' ? 'audio' : track.kind === 'video' ? 'video' : undefined,
          },
        ]
      : []
  );

const normalizeDataChannels = (
  channels:
    | Array<{
        location: 'local' | 'remote';
        dataChannelName: string;
        id?: number;
        sessionId?: string;
      }>
    | undefined
): CloudflareRealtimeDataChannel[] =>
  (channels ?? []).flatMap(channel =>
    typeof channel.id === 'number'
      ? [
          {
            dataChannelName: channel.dataChannelName,
            id: channel.id,
            location: channel.location,
            sessionId: channel.sessionId,
          },
        ]
      : []
  );

const buildViewerSourceUrl = (scope: CloudflareRealtimeScope, apiBaseUrl?: string): string => {
  const baseUrl =
    typeof apiBaseUrl === 'string' && /^https?:\/\//i.test(apiBaseUrl.trim())
      ? apiBaseUrl.trim()
      : typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://app.aglit.ai';
  const path = ROUTES.viewerSource
    .replace(':deviceId', encodeURIComponent(scope.deviceId))
    .replace(':workspaceId', encodeURIComponent(scope.workspaceId))
    .replace(':sessionId', encodeURIComponent(scope.sessionId))
    .replace(':agentId', encodeURIComponent(scope.agentId));
  const url = new URL(path, baseUrl);
  url.searchParams.set('streamId', scope.streamId);
  return url.toString();
};

export const createCloudflareRealtimeViewerInvoker =
  (
    client: PublicApiClient,
    options: { verifyPublicAuthBeforeCreate?: boolean } = {}
  ): CloudflareRealtimeOrchestrationInvoker =>
  async request => {
    const scopedSession = {
      deviceId: request.deviceId,
      sessionId: request.sessionId,
      workspaceId: request.workspaceId,
    };
    switch (request.action) {
      case 'create-session': {
        if (options.verifyPublicAuthBeforeCreate && typeof window !== 'undefined') {
          await verifyCurrentPublicAuth(window.location.href);
        }
        const input = {
          ...scopedSession,
          agentId: request.agentId,
          participantRole: request.role,
          streamId: request.streamId,
        } satisfies PublicApiRouteInput<typeof ROUTES.create>;
        const response = await invokeWithPublicAuthRecovery(() =>
          client.invoke(ROUTES.create, input)
        );
        return {
          sessionDescription: normalizeDescription(response.sessionDescription),
          sessionId: response.sessionId,
        };
      }
      case 'close-session': {
        const input = {
          ...scopedSession,
          realtimeSessionId: request.realtimeSessionId,
        } satisfies PublicApiRouteInput<typeof ROUTES.session>;
        try {
          await invokeWithPublicAuthRecovery(() => client.invoke(ROUTES.session, input));
        } catch (error) {
          // Retrying an acknowledged/expired viewer deletion is already complete.
          // Keep auth, scope, transport and other 404 failures visible to cleanup.
          if (
            !(error instanceof PublicApiClientError) ||
            error.status !== 404 ||
            !error.payload ||
            typeof error.payload !== 'object' ||
            (error.payload as Record<string, unknown>).error !== 'realtime_session_not_found'
          ) {
            throw error;
          }
        }
        return {};
      }
      case 'publisher-heartbeat':
        throw new Error('Viewer sessions cannot renew publisher source leases');
      case 'add-tracks': {
        const input = {
          ...scopedSession,
          realtimeSessionId: request.realtimeSessionId,
          tracks: request.tracks,
          ...(request.sessionDescription
            ? { sessionDescription: toCloudflareDescription(request.sessionDescription) }
            : {}),
        } satisfies PublicApiRouteInput<typeof ROUTES.tracks>;
        const response = await invokeWithPublicAuthRecovery(() =>
          client.invoke(ROUTES.tracks, input)
        );
        return {
          requiresImmediateRenegotiation: response.requiresImmediateRenegotiation,
          sessionDescription: normalizeDescription(response.sessionDescription),
          tracks: normalizeTracks(response.tracks),
        };
      }
      case 'renegotiate': {
        const input = {
          ...scopedSession,
          realtimeSessionId: request.realtimeSessionId,
          sessionDescription: toCloudflareDescription(request.sessionDescription),
        } satisfies PublicApiRouteInput<typeof ROUTES.renegotiate>;
        const response = await invokeWithPublicAuthRecovery(() =>
          client.invoke(ROUTES.renegotiate, input)
        );
        return { sessionDescription: normalizeDescription(response.sessionDescription) };
      }
      case 'establish-data-transport': {
        const input = {
          ...scopedSession,
          realtimeSessionId: request.realtimeSessionId,
          ...(request.sessionDescription
            ? { sessionDescription: toCloudflareDescription(request.sessionDescription) }
            : {}),
        } satisfies PublicApiRouteInput<typeof ROUTES.establishData>;
        const response = await invokeWithPublicAuthRecovery(() =>
          client.invoke(ROUTES.establishData, input)
        );
        return {
          dataChannel: normalizeDataChannels(response.dataChannel ? [response.dataChannel] : [])[0],
          requiresImmediateRenegotiation: response.requiresImmediateRenegotiation,
          sessionDescription: normalizeDescription(response.sessionDescription),
        };
      }
      case 'add-data-channels': {
        const input = {
          ...scopedSession,
          realtimeSessionId: request.realtimeSessionId,
          dataChannels: request.dataChannels,
        } satisfies PublicApiRouteInput<typeof ROUTES.dataChannels>;
        const response = await invokeWithPublicAuthRecovery(() =>
          client.invoke(ROUTES.dataChannels, input)
        );
        return { dataChannels: normalizeDataChannels(response.dataChannels) };
      }
      case 'update-data-channels': {
        const input = {
          ...scopedSession,
          realtimeSessionId: request.realtimeSessionId,
          dataChannels: request.dataChannels,
        } satisfies PublicApiRouteInput<typeof ROUTES.updateDataChannels>;
        const response = await invokeWithPublicAuthRecovery(() =>
          client.invoke(ROUTES.updateDataChannels, input)
        );
        return { dataChannels: normalizeDataChannels(response.dataChannels) };
      }
    }
  };

export const createCloudflareRealtimeViewerBindings = (
  client: PublicApiClient,
  scope: CloudflareRealtimeScope,
  iceServers?: RTCIceServer[],
  apiBaseUrl?: string,
  options: { verifyPublicAuthBeforeCreate?: boolean } = {}
): CloudflareRealtimeClientBindings => ({
  api: createCloudflareRealtimeSessionApi({
    iceServers,
    invoke: createCloudflareRealtimeViewerInvoker(client, options),
    role: 'viewer',
    scope,
  }),
  async getViewerSource(requestScope) {
    const requestUrl = buildViewerSourceUrl(requestScope, apiBaseUrl);
    const fetchViewerSource = () =>
      fetch(requestUrl, {
        credentials: 'include',
        headers: getRemotePublicApiAuthHeaders(),
      });
    let response = await fetchViewerSource();
    if (response.status === 401) {
      const repairResponse = await repairPublicAuth(requestUrl);
      if (repairResponse?.ok) {
        response = await fetchViewerSource();
      }
      if (response.status === 401) {
        dispatchPublicSessionAuthRequired('public_session_expired');
      }
    }
    const payload = (await response.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
      status?: 'pending' | 'ready';
      retryAfterMs?: number;
      publisherSessionId?: string;
      videoTrackName?: string;
      inputChannelMode?: 'per-viewer';
    };
    if (response.ok && payload.status === 'pending') {
      const error = new Error(
        payload.message || 'Cloudflare Realtime publisher is still starting.'
      );
      (error as Error & { code?: string; retryAfterMs?: number }).code =
        payload.error || 'publisher_not_ready';
      if (typeof payload.retryAfterMs === 'number') {
        (error as Error & { retryAfterMs?: number }).retryAfterMs = payload.retryAfterMs;
      }
      throw error;
    }
    if (!response.ok || !payload.publisherSessionId || !payload.videoTrackName) {
      const error = new Error(payload.message || 'Cloudflare Realtime publisher is unavailable.');
      if (payload.error) {
        (error as Error & { code?: string }).code = payload.error;
      }
      throw error;
    }
    return {
      publisherSessionId: payload.publisherSessionId,
      videoTrackName: payload.videoTrackName,
      ...(payload.inputChannelMode ? { inputChannelMode: payload.inputChannelMode } : {}),
    };
  },
});

export const createDefaultCloudflareRealtimeViewerBindings = (
  scope: CloudflareRealtimeScope,
  iceServers?: RTCIceServer[]
): CloudflareRealtimeClientBindings => {
  const apiBaseUrl = resolveCloudflareRealtimePublicApiTransportBaseUrl(getApiBaseUrl());
  return createCloudflareRealtimeViewerBindings(
    createPublicApiClient({
      baseUrl: apiBaseUrl,
      credentials: 'include',
      resolveHeaders: () => getRemotePublicApiAuthHeaders(),
    }),
    scope,
    iceServers,
    apiBaseUrl,
    { verifyPublicAuthBeforeCreate: true }
  );
};
