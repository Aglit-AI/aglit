export const CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK = 'aglit-remote-desktop-video';
export const CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL = 'aglit-remote-desktop-input-v1';
export const CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL = 'aglit-remote-desktop-cursor-v1';

// Cloudflare Realtime is the media fanout and low-latency input transport. The
// control plane must use its own peer/session: renegotiating the media peer for
// data channels can make Cloudflare reject negotiation and tear down healthy
// video. Keeping the lifecycles separate makes control failure fall back to the
// authenticated runtime API without disturbing the stream.
export const CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED = true;

export type CloudflareRealtimeRole = 'publisher' | 'viewer';
export type CloudflareRealtimeState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'closed';

export type CloudflareRealtimeDisconnectDiagnostic = {
  component: 'publisher' | 'viewer';
  correlationId: string;
  reason: string;
  timestamp: string;
  sessionId: string | null;
  reconnectAttempt: number;
  reconnectDelayMs?: number;
  connectionState: RTCPeerConnectionState | null;
  iceConnectionState: RTCIceConnectionState | null;
  iceGatheringState: RTCIceGatheringState | null;
  signalingState: RTCSignalingState | null;
  browserOnline: boolean | null;
  visibilityState: DocumentVisibilityState | null;
  mediaTrackState?: MediaStreamTrackState | null;
  mediaTrackMuted?: boolean | null;
  inputChannelState?: RTCDataChannelState | null;
  error?: string;
  stats?: Record<string, string | number | boolean | null>;
};

export type CloudflareRealtimeScope = {
  agentId: string;
  deviceId: string;
  sessionId: string;
  streamId: string;
  workspaceId: string;
};

export type CloudflareRealtimeSession = {
  sessionId: string;
  iceServers?: RTCIceServer[];
};

export type CloudflareRealtimeTrack = {
  errorCode?: string;
  errorDescription?: string;
  location: 'local' | 'remote';
  mid?: string;
  sessionId?: string;
  trackName: string;
  kind?: 'audio' | 'video';
  simulcast?: {
    preferredRid: string;
    priorityOrdering: 'none' | 'asciibetical';
    ridNotAvailable: 'none' | 'asciibetical';
  };
};

export type CloudflareRealtimeTracksResponse = {
  requiresImmediateRenegotiation: boolean;
  sessionDescription?: RTCSessionDescriptionInit;
  tracks: CloudflareRealtimeTrack[];
};

export type CloudflareRealtimeDataChannel = {
  dataChannelName: string;
  id: number;
  location: 'local' | 'remote';
  sessionId?: string;
};

export interface CloudflareRealtimeSessionApi {
  createSession(input: {
    correlationId: string;
    role: CloudflareRealtimeRole;
  }): Promise<CloudflareRealtimeSession>;
  addTracks(input: {
    sessionId: string;
    sessionDescription?: RTCSessionDescriptionInit;
    tracks: CloudflareRealtimeTrack[];
  }): Promise<CloudflareRealtimeTracksResponse>;
  heartbeatPublisher?(
    sessionId: string,
    videoTrackName: string
  ): Promise<{ leaseExpiresAt?: string }>;
  renegotiate(input: {
    sessionId: string;
    sessionDescription: RTCSessionDescriptionInit;
  }): Promise<{ sessionDescription?: RTCSessionDescriptionInit }>;
  establishDataChannelTransport(input: {
    sessionId: string;
    sessionDescription?: RTCSessionDescriptionInit;
  }): Promise<{
    dataChannel?: CloudflareRealtimeDataChannel;
    requiresImmediateRenegotiation: boolean;
    sessionDescription?: RTCSessionDescriptionInit;
  }>;
  addDataChannels(input: {
    dataChannels: Array<{
      dataChannelName: string;
      location: 'local' | 'remote';
      sessionId?: string;
      waitForAck?: boolean;
      canReply?: boolean;
    }>;
    sessionId: string;
  }): Promise<{ dataChannels: CloudflareRealtimeDataChannel[] }>;
  updateDataChannels?(input: {
    dataChannels: Array<{
      dataChannelName: string;
      location: 'local' | 'remote';
      sessionId?: string;
      canReply?: boolean;
    }>;
    sessionId: string;
  }): Promise<{ dataChannels?: CloudflareRealtimeDataChannel[] }>;
  closeSession?(sessionId: string): Promise<void>;
}

export type CloudflareRealtimeSource = {
  publisherSessionId: string;
  videoTrackName: string;
};

export type CloudflareRealtimeClientBindings = {
  api: CloudflareRealtimeSessionApi;
  getViewerSource(scope: CloudflareRealtimeScope): Promise<CloudflareRealtimeSource>;
  registerViewerSession?(scope: CloudflareRealtimeScope, viewerSessionId: string): Promise<void>;
};

export type RemoteDesktopInputPacket = { type: string; [key: string]: unknown };

export type RemoteDesktopInputHeartbeat = {
  type: 'inputPing';
  nonce: string;
  sentAt: number;
};

export type RemoteDesktopInputControlHello = {
  type: 'inputControlHello';
  protocolVersion: 2;
  sentAt: number;
  email?: string;
  viewerSessionId?: string;
};

export type RemoteDesktopInputTakeControl = {
  type: 'takeControl';
  sentAt: number;
  email?: string;
  viewerSessionId?: string;
};

export type RemoteDesktopInputControlState = {
  type: 'inputControlState';
  protocolVersion: 2;
  connectedEmails: string[];
  connectedViewerCount?: number;
  hasControl: boolean;
  ownerEmail?: string;
  ownerViewerSessionId: string | null;
};

export type RemoteDesktopInputControlReady = {
  type: 'inputControlReady';
  protocolVersion: 2;
  heartbeatIntervalMs: number;
  heartbeatTimeoutMs: number;
};

export type RemoteDesktopInputHeartbeatReply = {
  type: 'inputPong';
  nonce: string;
  sentAt: number;
  hostReceivedAt: number;
};

export type RemoteDesktopInputAck = {
  type: 'inputAck';
  inputDebugId?: string;
  seq?: number;
  status: 'received' | 'accepted' | 'dropped-stale' | 'failed' | 'not-controller';
  hostReceivedAt: number;
};

export interface RemoteDesktopInputTransport {
  readonly readyState: RTCDataChannelState;
  readonly bufferedAmount: number;
  send(payload: string): void;
  subscribeReliableDeliveryFailures?(
    handler: (payload: Record<string, unknown>) => void
  ): () => void;
  close(): void;
}

let bindings: CloudflareRealtimeClientBindings | null = null;

export const registerCloudflareRealtimeClientBindings = (
  nextBindings: CloudflareRealtimeClientBindings
): (() => void) => {
  bindings = nextBindings;
  return () => {
    if (bindings === nextBindings) {
      bindings = null;
    }
  };
};

export const getCloudflareRealtimeClientBindings = (): CloudflareRealtimeClientBindings => {
  if (!bindings) {
    throw new Error('Cloudflare Realtime SFU client bindings are not registered');
  }
  return bindings;
};
