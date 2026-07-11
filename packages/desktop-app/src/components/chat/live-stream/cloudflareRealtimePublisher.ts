import {
  establishCloudflareDataChannelTransport,
  waitForCloudflareIceGathering,
} from './cloudflareRealtimePeer';
import {
  CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK,
  type CloudflareRealtimeSessionApi,
  type CloudflareRealtimeSource,
  type CloudflareRealtimeState,
  type RemoteDesktopInputPacket,
} from './cloudflareRealtimeProtocol';

const RECONNECT_DELAY_MS = 1_500;

export type CloudflareRealtimePublisherOptions = {
  api: CloudflareRealtimeSessionApi;
  correlationId: string;
  createPeer?: (configuration: RTCConfiguration) => RTCPeerConnection;
  onInput: (packet: RemoteDesktopInputPacket, viewerSessionId: string) => Promise<void>;
  onPublished?: (source: CloudflareRealtimeSource) => Promise<void> | void;
  onStateChange?: (state: CloudflareRealtimeState) => void;
};

export class CloudflareRealtimePublisher {
  private readonly options: CloudflareRealtimePublisherOptions;
  private readonly createPeer: (configuration: RTCConfiguration) => RTCPeerConnection;
  private peer: RTCPeerConnection | null = null;
  private mediaStream: MediaStream | null = null;
  private sessionId: string | null = null;
  private cursorChannel: RTCDataChannel | null = null;
  private inputChannels = new Map<string, RTCDataChannel>();
  private connectPromise: Promise<CloudflareRealtimeSource> | null = null;
  private reconnectTimer: number | null = null;
  private closed = false;

  constructor(options: CloudflareRealtimePublisherOptions) {
    this.options = options;
    this.createPeer = options.createPeer ?? (configuration => new RTCPeerConnection(configuration));
  }

  async connect(mediaStream: MediaStream): Promise<CloudflareRealtimeSource> {
    this.mediaStream = mediaStream;
    if (this.connectPromise) {
      return this.connectPromise;
    }
    if (this.closed) {
      throw new Error('Cloudflare Realtime publisher is closed');
    }
    this.connectPromise = this.connectInternal(false).finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async connectInternal(reconnecting: boolean): Promise<CloudflareRealtimeSource> {
    const mediaStream = this.mediaStream;
    const videoTrack = mediaStream?.getVideoTracks()[0];
    if (!mediaStream || !videoTrack) {
      throw new Error('Remote desktop capture did not provide a video track');
    }
    this.options.onStateChange?.(reconnecting ? 'reconnecting' : 'connecting');
    const previousSessionId = this.sessionId;
    this.disposePeer();
    if (previousSessionId) {
      await this.options.api.closeSession?.(previousSessionId).catch(() => undefined);
    }
    const session = await this.options.api.createSession({
      correlationId: this.options.correlationId,
      role: 'publisher',
    });
    this.sessionId = session.sessionId;
    const peer = this.createPeer({
      bundlePolicy: 'max-bundle',
      iceServers: session.iceServers ?? [{ urls: 'stun:stun.cloudflare.com:3478' }],
    });
    this.peer = peer;
    this.watchConnection(peer);
    const transceiver = peer.addTransceiver(videoTrack, {
      direction: 'sendonly',
      sendEncodings: [
        { rid: 'f', maxBitrate: 12_000_000, maxFramerate: 30 },
        { rid: 'h', maxBitrate: 4_000_000, maxFramerate: 24, scaleResolutionDownBy: 2 },
        { rid: 'q', maxBitrate: 1_200_000, maxFramerate: 15, scaleResolutionDownBy: 4 },
      ],
      streams: [mediaStream],
    });
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await waitForCloudflareIceGathering(peer);
    const tracksResponse = await this.options.api.addTracks({
      sessionId: session.sessionId,
      sessionDescription: peer.localDescription ?? offer,
      tracks: [
        {
          location: 'local',
          mid: transceiver.mid ?? '0',
          trackName: CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK,
        },
      ],
    });
    if (!tracksResponse.sessionDescription) {
      throw new Error('Cloudflare Realtime did not answer the publisher offer');
    }
    await peer.setRemoteDescription(tracksResponse.sessionDescription);
    await establishCloudflareDataChannelTransport(this.options.api, peer, session.sessionId);
    const cursorResponse = await this.options.api.addDataChannels({
      sessionId: session.sessionId,
      dataChannels: [
        { location: 'local', dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL },
      ],
    });
    const cursor = cursorResponse.dataChannels[0];
    if (!cursor) {
      throw new Error('Cloudflare Realtime did not create the cursor data channel');
    }
    this.cursorChannel = peer.createDataChannel(CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL, {
      negotiated: true,
      id: cursor.id,
      ordered: false,
      maxRetransmits: 0,
    });
    const source = {
      publisherSessionId: session.sessionId,
      videoTrackName: CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK,
    };
    await this.options.onPublished?.(source);
    this.options.onStateChange?.('connected');
    return source;
  }

  async attachViewerInput(viewerSessionId: string): Promise<void> {
    if (!this.peer || !this.sessionId || this.inputChannels.has(viewerSessionId)) {
      return;
    }
    const response = await this.options.api.addDataChannels({
      sessionId: this.sessionId,
      dataChannels: [
        {
          location: 'remote',
          sessionId: viewerSessionId,
          dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
          waitForAck: true,
        },
      ],
    });
    const descriptor = response.dataChannels[0];
    if (!descriptor) {
      throw new Error('Cloudflare Realtime did not attach the viewer input channel');
    }
    const channel = this.peer.createDataChannel(
      `${CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL}-${viewerSessionId}`,
      { negotiated: true, id: descriptor.id, ordered: true }
    );
    channel.addEventListener('open', () => channel.send('ack'), { once: true });
    channel.addEventListener('message', event => {
      try {
        void this.options.onInput(JSON.parse(String(event.data)), viewerSessionId);
      } catch (error) {
        console.warn('[CloudflareRealtimePublisher] Invalid input packet', error);
      }
    });
    this.inputChannels.set(viewerSessionId, channel);
  }

  async replaceCapture(mediaStream: MediaStream): Promise<void> {
    const track = mediaStream.getVideoTracks()[0];
    const sender = this.peer?.getSenders().find(candidate => candidate.track?.kind === 'video');
    if (!track || !sender) {
      throw new Error('Cannot replace Cloudflare Realtime capture before publishing');
    }
    this.mediaStream = mediaStream;
    await sender.replaceTrack(track);
  }

  publishCursor(cursor: unknown): void {
    if (this.cursorChannel?.readyState === 'open') {
      this.cursorChannel.send(JSON.stringify(cursor));
    }
  }

  private watchConnection(peer: RTCPeerConnection): void {
    peer.addEventListener('connectionstatechange', () => {
      if (peer !== this.peer || this.closed) {
        return;
      }
      if (peer.connectionState === 'connected') {
        this.options.onStateChange?.('connected');
      } else if (peer.connectionState === 'failed') {
        this.scheduleReconnect(0);
      } else if (peer.connectionState === 'disconnected') {
        this.scheduleReconnect(RECONNECT_DELAY_MS);
      }
    });
  }

  private scheduleReconnect(delayMs: number): void {
    if (this.reconnectTimer != null || this.closed) {
      return;
    }
    this.options.onStateChange?.('reconnecting');
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectInternal(true).catch(error => {
        console.warn('[CloudflareRealtimePublisher] Reconnect failed', error);
        this.scheduleReconnect(RECONNECT_DELAY_MS);
      });
    }, delayMs);
  }

  private disposePeer(): void {
    this.cursorChannel?.close();
    this.cursorChannel = null;
    for (const channel of this.inputChannels.values()) {
      channel.close();
    }
    this.inputChannels.clear();
    this.peer?.close();
    this.peer = null;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer != null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const sessionId = this.sessionId;
    this.sessionId = null;
    this.disposePeer();
    if (sessionId) {
      await this.options.api.closeSession?.(sessionId);
    }
    this.options.onStateChange?.('closed');
  }
}
