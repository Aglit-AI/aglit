import {
  createPublicApiClient,
  type PublicApiClient,
  type PublicApiRouteInput,
} from '@aglit-ai/public-api-client';

import { getRemotePublicApiAuthHeaders } from '../../../config/api';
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
  tracks:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/tracks',
  renegotiate:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/renegotiate',
  establishData:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels/establish',
  dataChannels:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/sessions/:realtimeSessionId/datachannels',
  viewerSource:
    '/remote-access/api/devices/:deviceId/workspaces/:workspaceId/chats/:sessionId/remote-desktop/realtime/agents/:agentId/viewer-source',
} as const;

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
      }>
    | undefined
): CloudflareRealtimeTrack[] =>
  (tracks ?? []).flatMap(track =>
    track.trackName
      ? [
          {
            location: track.location,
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

export const createCloudflareRealtimeViewerInvoker =
  (client: PublicApiClient): CloudflareRealtimeOrchestrationInvoker =>
  async request => {
    const scopedSession = {
      agentId: request.agentId,
      deviceId: request.deviceId,
      sessionId: request.sessionId,
      workspaceId: request.workspaceId,
    };
    switch (request.action) {
      case 'create-session': {
        const input = {
          ...scopedSession,
          participantRole: request.role,
        } satisfies PublicApiRouteInput<typeof ROUTES.create>;
        const response = await client.invoke(ROUTES.create, input);
        return {
          sessionDescription: normalizeDescription(response.sessionDescription),
          sessionId: response.sessionId,
        };
      }
      case 'add-tracks': {
        const input = {
          ...scopedSession,
          realtimeSessionId: request.realtimeSessionId,
          tracks: request.tracks,
          ...(request.sessionDescription
            ? { sessionDescription: toCloudflareDescription(request.sessionDescription) }
            : {}),
        } satisfies PublicApiRouteInput<typeof ROUTES.tracks>;
        const response = await client.invoke(ROUTES.tracks, input);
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
        const response = await client.invoke(ROUTES.renegotiate, input);
        return { sessionDescription: normalizeDescription(response.sessionDescription) };
      }
      case 'establish-data-transport': {
        const input = {
          ...scopedSession,
          realtimeSessionId: request.realtimeSessionId,
          sessionDescription: toCloudflareDescription(request.sessionDescription),
        } satisfies PublicApiRouteInput<typeof ROUTES.establishData>;
        const response = await client.invoke(ROUTES.establishData, input);
        return {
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
        const response = await client.invoke(ROUTES.dataChannels, input);
        return { dataChannels: normalizeDataChannels(response.dataChannels) };
      }
    }
  };

export const createCloudflareRealtimeViewerBindings = (
  client: PublicApiClient,
  scope: CloudflareRealtimeScope,
  iceServers?: RTCIceServer[]
): CloudflareRealtimeClientBindings => ({
  api: createCloudflareRealtimeSessionApi({
    iceServers,
    invoke: createCloudflareRealtimeViewerInvoker(client),
    role: 'viewer',
    scope,
  }),
  async getViewerSource(requestScope) {
    const input = {
      agentId: requestScope.agentId,
      deviceId: requestScope.deviceId,
      sessionId: requestScope.sessionId,
      workspaceId: requestScope.workspaceId,
    } satisfies PublicApiRouteInput<typeof ROUTES.viewerSource>;
    const response = await client.invoke(ROUTES.viewerSource, input);
    return {
      publisherSessionId: response.publisherSessionId,
      videoTrackName: response.videoTrackName,
    };
  },
});

export const createDefaultCloudflareRealtimeViewerBindings = (
  scope: CloudflareRealtimeScope,
  iceServers?: RTCIceServer[]
): CloudflareRealtimeClientBindings =>
  createCloudflareRealtimeViewerBindings(
    createPublicApiClient({
      baseUrl:
        typeof window !== 'undefined' && window.location?.origin
          ? window.location.origin
          : 'https://app.aglit.ai',
      credentials: 'include',
      resolveHeaders: () => getRemotePublicApiAuthHeaders(),
    }),
    scope,
    iceServers
  );
