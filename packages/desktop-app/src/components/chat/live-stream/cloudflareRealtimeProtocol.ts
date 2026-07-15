export const CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK = 'aglit-remote-desktop-video';
export const CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL = 'aglit-remote-desktop-input-v1';
export const CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL = 'aglit-remote-desktop-cursor-v1';

// Cloudflare Realtime is the media fanout. Remote-control commands already have
// an authenticated runtime API path, and attempting to add data channels to the
// media peer currently makes Cloudflare reject the negotiation and tears down a
// healthy video track. Keep media and control lifecycles independent.
export const CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED = false;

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
  renegotiate(input: {
    sessionId: string;
    sessionDescription: RTCSessionDescriptionInit;
  }): Promise<void>;
  establishDataChannelTransport(input: {
    sessionId: string;
    sessionDescription: RTCSessionDescriptionInit;
  }): Promise<{
    requiresImmediateRenegotiation: boolean;
    sessionDescription?: RTCSessionDescriptionInit;
  }>;
  addDataChannels(input: {
    dataChannels: Array<{
      dataChannelName: string;
      location: 'local' | 'remote';
      sessionId?: string;
      waitForAck?: boolean;
    }>;
    sessionId: string;
  }): Promise<{ dataChannels: CloudflareRealtimeDataChannel[] }>;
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

export interface RemoteDesktopInputTransport {
  readonly readyState: RTCDataChannelState;
  readonly bufferedAmount: number;
  send(payload: string): void;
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
