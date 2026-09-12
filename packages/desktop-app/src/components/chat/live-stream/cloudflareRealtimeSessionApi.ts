import type {
  CloudflareRealtimeDataChannel,
  CloudflareRealtimeRole,
  CloudflareRealtimeScope,
  CloudflareRealtimeSessionApi,
  CloudflareRealtimeTrack,
  CloudflareRealtimeTracksResponse,
} from './cloudflareRealtimeProtocol';

export type CloudflareRealtimeManagedDeviceIdentity = {
  deviceId: string;
  keyFingerprint: string;
};

export type CloudflareRealtimeManagedDeviceTransportRequest = {
  body: Record<string, unknown>;
  deviceId: string;
  keyFingerprint: string;
  method: 'DELETE' | 'POST' | 'PUT';
  path: string;
};

export type CloudflareRealtimeManagedDeviceTransport = (
  request: CloudflareRealtimeManagedDeviceTransportRequest
) => Promise<CloudflareRealtimeOrchestrationResponse>;

type ScopedRequestBase = {
  agentId: string;
  deviceId: string;
  role: CloudflareRealtimeRole;
  sessionId: string;
  streamId: string;
  workspaceId: string;
};

export type CloudflareRealtimeOrchestrationRequest = ScopedRequestBase &
  (
    | { action: 'create-session'; inputChannelMode?: 'per-viewer' }
    | { action: 'close-session'; realtimeSessionId: string }
    | { action: 'publisher-heartbeat'; realtimeSessionId: string; videoTrackName: string }
    | {
        action: 'add-tracks';
        realtimeSessionId: string;
        sessionDescription?: RTCSessionDescriptionInit;
        tracks: CloudflareRealtimeTrack[];
      }
    | {
        action: 'renegotiate';
        realtimeSessionId: string;
        sessionDescription: RTCSessionDescriptionInit;
      }
    | {
        action: 'establish-data-transport';
        realtimeSessionId: string;
        sessionDescription?: RTCSessionDescriptionInit;
      }
    | {
        action: 'add-data-channels';
        dataChannels: Array<{
          dataChannelName: string;
          location: 'local' | 'remote';
          sessionId?: string;
          waitForAck?: boolean;
          canReply?: boolean;
        }>;
        realtimeSessionId: string;
      }
    | {
        action: 'update-data-channels';
        dataChannels: Array<{
          dataChannelName: string;
          location: 'local' | 'remote';
          sessionId?: string;
          canReply?: boolean;
        }>;
        realtimeSessionId: string;
      }
  );

export type CloudflareRealtimeOrchestrationResponse = {
  dataChannel?: CloudflareRealtimeDataChannel;
  dataChannels?: CloudflareRealtimeDataChannel[];
  requiresImmediateRenegotiation?: boolean;
  sessionDescription?: RTCSessionDescriptionInit;
  sessionId?: string;
  tracks?: CloudflareRealtimeTracksResponse['tracks'];
  leaseExpiresAt?: string;
};

/**
 * Banach supplies this from the persistent process bridge. Publisher requests must be
 * signed there with the managed-device private key; browser cookies are not valid.
 */
export type CloudflareRealtimeOrchestrationInvoker = (
  request: CloudflareRealtimeOrchestrationRequest
) => Promise<CloudflareRealtimeOrchestrationResponse>;

const encodePathPart = (value: string): string => encodeURIComponent(value);

// Browser RTCSessionDescription instances expose `type` and `sdp` through the
// platform object rather than as ordinary enumerable fields. Electron's
// contextBridge/IPC structured clone can therefore turn the instance into `{}`.
// Normalize it at the managed-device request boundary so Cloudflare receives
// the publisher offer and can return its answer.
const serializeSessionDescription = (
  description: RTCSessionDescriptionInit
): RTCSessionDescriptionInit => ({
  type: description.type,
  ...(typeof description.sdp === 'string' ? { sdp: description.sdp } : {}),
});

export const buildCloudflareRealtimePublicApiRequest = (
  request: CloudflareRealtimeOrchestrationRequest
): Pick<CloudflareRealtimeManagedDeviceTransportRequest, 'body' | 'method' | 'path'> => {
  const scopePath = `/remote-access/api/devices/${encodePathPart(request.deviceId)}/workspaces/${encodePathPart(request.workspaceId)}/chats/${encodePathPart(request.sessionId)}/remote-desktop/realtime`;
  if (request.action === 'create-session') {
    return {
      method: 'POST',
      path: `${scopePath}/sessions`,
      body: {
        agentId: request.agentId,
        participantRole: request.role,
        streamId: request.streamId,
        ...(request.inputChannelMode ? { inputChannelMode: request.inputChannelMode } : {}),
      },
    };
  }
  const sessionPath = `${scopePath}/sessions/${encodePathPart(request.realtimeSessionId)}`;
  switch (request.action) {
    case 'close-session':
      return {
        method: 'DELETE',
        path: sessionPath,
        body: {},
      };
    case 'publisher-heartbeat':
      return {
        method: 'PUT',
        path: `${sessionPath}/publisher-heartbeat`,
        body: { videoTrackName: request.videoTrackName },
      };
    case 'add-tracks':
      return {
        method: 'POST',
        path: `${sessionPath}/tracks`,
        body: {
          tracks: request.tracks,
          ...(request.sessionDescription
            ? { sessionDescription: serializeSessionDescription(request.sessionDescription) }
            : {}),
        },
      };
    case 'renegotiate':
      return {
        method: 'PUT',
        path: `${sessionPath}/renegotiate`,
        body: {
          sessionDescription: serializeSessionDescription(request.sessionDescription),
        },
      };
    case 'establish-data-transport':
      return {
        method: 'POST',
        path: `${sessionPath}/datachannels/establish`,
        body: request.sessionDescription
          ? { sessionDescription: serializeSessionDescription(request.sessionDescription) }
          : {},
      };
    case 'add-data-channels':
      return {
        method: 'POST',
        path: `${sessionPath}/datachannels`,
        body: { dataChannels: request.dataChannels },
      };
    case 'update-data-channels':
      return {
        method: 'PUT',
        path: `${sessionPath}/datachannels/update`,
        body: { dataChannels: request.dataChannels },
      };
  }
};

export const createManagedDeviceCloudflareRealtimeInvoker =
  (options: {
    identity: CloudflareRealtimeManagedDeviceIdentity;
    transport: CloudflareRealtimeManagedDeviceTransport;
  }): CloudflareRealtimeOrchestrationInvoker =>
  async request => {
    if (request.deviceId !== options.identity.deviceId) {
      throw new Error('Managed-device signer scope does not match the Realtime request');
    }
    return options.transport({
      ...buildCloudflareRealtimePublicApiRequest(request),
      deviceId: options.identity.deviceId,
      keyFingerprint: options.identity.keyFingerprint,
    });
  };

export type CloudflareRealtimeSessionApiOptions = {
  iceServers?: RTCIceServer[];
  invoke: CloudflareRealtimeOrchestrationInvoker;
  role: CloudflareRealtimeRole;
  scope: CloudflareRealtimeScope;
};

export const createCloudflareRealtimeSessionApi = (
  options: CloudflareRealtimeSessionApiOptions
): CloudflareRealtimeSessionApi => {
  const base = {
    agentId: options.scope.agentId,
    deviceId: options.scope.deviceId,
    role: options.role,
    sessionId: options.scope.sessionId,
    streamId: options.scope.streamId,
    workspaceId: options.scope.workspaceId,
  };
  return {
    async createSession(input) {
      const response = await options.invoke({
        ...base,
        action: 'create-session',
        ...(input.inputChannelMode ? { inputChannelMode: input.inputChannelMode } : {}),
      });
      if (!response.sessionId) {
        throw new Error('Cloudflare Realtime session bootstrap returned no sessionId');
      }
      return { sessionId: response.sessionId, iceServers: options.iceServers };
    },
    async closeSession(sessionId) {
      await options.invoke({
        ...base,
        action: 'close-session',
        realtimeSessionId: sessionId,
      });
    },
    async heartbeatPublisher(sessionId, videoTrackName) {
      const response = await options.invoke({
        ...base,
        action: 'publisher-heartbeat',
        realtimeSessionId: sessionId,
        videoTrackName,
      });
      return { leaseExpiresAt: response.leaseExpiresAt };
    },
    async addTracks(input) {
      const response = await options.invoke({
        ...base,
        action: 'add-tracks',
        realtimeSessionId: input.sessionId,
        sessionDescription: input.sessionDescription,
        tracks: input.tracks,
      });
      return {
        requiresImmediateRenegotiation: response.requiresImmediateRenegotiation === true,
        sessionDescription: response.sessionDescription,
        tracks: response.tracks ?? [],
      };
    },
    async renegotiate(input) {
      const response = await options.invoke({
        ...base,
        action: 'renegotiate',
        realtimeSessionId: input.sessionId,
        sessionDescription: input.sessionDescription,
      });
      return { sessionDescription: response.sessionDescription };
    },
    async establishDataChannelTransport(input) {
      const response = await options.invoke({
        ...base,
        action: 'establish-data-transport',
        realtimeSessionId: input.sessionId,
        sessionDescription: input.sessionDescription,
      });
      return {
        dataChannel: response.dataChannel,
        requiresImmediateRenegotiation: response.requiresImmediateRenegotiation === true,
        sessionDescription: response.sessionDescription,
      };
    },
    async addDataChannels(input) {
      const response = await options.invoke({
        ...base,
        action: 'add-data-channels',
        realtimeSessionId: input.sessionId,
        dataChannels: input.dataChannels,
      });
      return { dataChannels: response.dataChannels ?? [] };
    },
    async updateDataChannels(input) {
      const response = await options.invoke({
        ...base,
        action: 'update-data-channels',
        realtimeSessionId: input.sessionId,
        dataChannels: input.dataChannels,
      });
      return { dataChannels: response.dataChannels ?? [] };
    },
  };
};
