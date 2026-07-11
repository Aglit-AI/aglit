export const CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK = 'aglit-remote-desktop-video';
export const CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL = 'aglit-remote-desktop-input-v1';
export const CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL = 'aglit-remote-desktop-cursor-v1';

export type CloudflareRealtimeRole = 'publisher' | 'viewer';
export type CloudflareRealtimeState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'closed';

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
  readonly readyState: 'connecting' | 'open' | 'closed';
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
