import {
  applyCloudflareRemoteOffer,
  establishCloudflareDataChannelTransport,
} from './cloudflareRealtimePeer';
import {
  CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
  type CloudflareRealtimeSessionApi,
  type CloudflareRealtimeSource,
  type CloudflareRealtimeState,
  type RemoteDesktopInputTransport,
} from './cloudflareRealtimeProtocol';

const RECONNECT_DELAY_MS = 1_500;
const SOURCE_RETRY_DELAYS_MS = [0, 300, 750, 1_500, 3_000] as const;

export type CloudflareRealtimeViewerOptions = {
  api: CloudflareRealtimeSessionApi;
  correlationId: string;
  createPeer?: (configuration: RTCConfiguration) => RTCPeerConnection;
  getSource: () => Promise<CloudflareRealtimeSource>;
  onCursor?: (cursor: unknown) => void;
  onSession?: (sessionId: string) => void;
  onStateChange?: (state: CloudflareRealtimeState) => void;
  onStream?: (stream: MediaStream | null) => void;
};

export class CloudflareRealtimeViewer {
  private readonly options: CloudflareRealtimeViewerOptions;
  private readonly createPeer: (configuration: RTCConfiguration) => RTCPeerConnection;
  private peer: RTCPeerConnection | null = null;
  private inputChannel: RTCDataChannel | null = null;
  private cursorChannel: RTCDataChannel | null = null;
  private sessionId: string | null = null;
  private reconnectTimer: number | null = null;
  private connectPromise: Promise<void> | null = null;
  private closed = false;

  readonly inputTransport: RemoteDesktopInputTransport;

  constructor(options: CloudflareRealtimeViewerOptions) {
    this.options = options;
    this.createPeer = options.createPeer ?? (configuration => new RTCPeerConnection(configuration));
    const viewer = this;
    this.inputTransport = {
      get bufferedAmount() {
        return viewer.inputChannel?.bufferedAmount ?? 0;
      },
      get readyState() {
        return viewer.closed
          ? 'closed'
          : viewer.inputChannel?.readyState === 'open'
            ? 'open'
            : 'connecting';
      },
      send(payload: string) {
        if (viewer.inputChannel?.readyState !== 'open') {
          throw new Error('Cloudflare Realtime input channel is not open');
        }
        viewer.inputChannel.send(payload);
      },
      close() {
        void viewer.close();
      },
    };
  }

  async connect(): Promise<void> {
    if (this.connectPromise) {
      return this.connectPromise;
    }
    this.closed = false;
    this.connectPromise = this.connectInternal(false).finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async connectInternal(reconnecting: boolean): Promise<void> {
    this.options.onStateChange?.(reconnecting ? 'reconnecting' : 'connecting');
    this.disposePeer();
    const session = await this.options.api.createSession({
      correlationId: this.options.correlationId,
      role: 'viewer',
    });
    this.sessionId = session.sessionId;
    this.options.onSession?.(session.sessionId);
    let source: CloudflareRealtimeSource;
    try {
      source = await this.resolveSourceAfterSession();
    } catch (error) {
      await this.options.api.closeSession?.(session.sessionId).catch(closeError => {
        console.warn('[CloudflareRealtimeViewer] Failed to close abandoned viewer session', closeError);
      });
      if (this.sessionId === session.sessionId) {
        this.sessionId = null;
      }
      throw error;
    }
    const peer = this.createPeer({
      bundlePolicy: 'max-bundle',
      iceServers: session.iceServers ?? [{ urls: 'stun:stun.cloudflare.com:3478' }],
    });
    this.peer = peer;
    this.watchConnection(peer);
    peer.addEventListener('track', event => {
      if (peer === this.peer) {
        event.track.addEventListener('ended', () => this.scheduleReconnect(0), { once: true });
        this.options.onStream?.(event.streams[0] ?? new MediaStream([event.track]));
      }
    });
    await establishCloudflareDataChannelTransport(this.options.api, peer, session.sessionId);
    const tracksResponse = await this.options.api.addTracks({
      sessionId: session.sessionId,
      tracks: [
        {
          location: 'remote',
          sessionId: source.publisherSessionId,
          trackName: source.videoTrackName,
          simulcast: {
            preferredRid: 'f',
            priorityOrdering: 'asciibetical',
            ridNotAvailable: 'asciibetical',
          },
        },
      ],
    });
    await applyCloudflareRemoteOffer(this.options.api, peer, session.sessionId, tracksResponse);
    const dataResponse = await this.options.api.addDataChannels({
      sessionId: session.sessionId,
      dataChannels: [
        { location: 'local', dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL },
        {
          location: 'remote',
          sessionId: source.publisherSessionId,
          dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL,
          waitForAck: true,
        },
      ],
    });
    const input = dataResponse.dataChannels.find(channel => channel.location === 'local');
    const cursor = dataResponse.dataChannels.find(channel => channel.location === 'remote');
    if (!input || !cursor) {
      throw new Error('Cloudflare Realtime did not create remote desktop data channels');
    }
    this.inputChannel = peer.createDataChannel(CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL, {
      negotiated: true,
      id: input.id,
      ordered: true,
    });
    this.cursorChannel = peer.createDataChannel(
      `${CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL}-subscribed`,
      { negotiated: true, id: cursor.id, ordered: false, maxRetransmits: 0 }
    );
    this.cursorChannel.addEventListener('open', () => this.cursorChannel?.send('ack'), {
      once: true,
    });
    this.cursorChannel.addEventListener('message', event => {
      try {
        this.options.onCursor?.(JSON.parse(String(event.data)));
      } catch (error) {
        console.warn('[CloudflareRealtimeViewer] Invalid cursor packet', error);
      }
    });
    this.options.onStateChange?.('connected');
  }

  private async resolveSourceAfterSession(): Promise<CloudflareRealtimeSource> {
    let lastError: unknown;
    for (const delayMs of SOURCE_RETRY_DELAYS_MS) {
      if (delayMs > 0) {
        await this.delay(delayMs);
      }
      if (this.closed) {
        throw new Error('Cloudflare Realtime viewer was closed before publisher source resolved');
      }
      try {
        return await this.options.getSource();
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('Cloudflare Realtime publisher source did not become ready');
  }

  private async delay(ms: number): Promise<void> {
    await new Promise(resolve => window.setTimeout(resolve, ms));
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
        console.warn('[CloudflareRealtimeViewer] Reconnect failed', error);
        this.scheduleReconnect(RECONNECT_DELAY_MS);
      });
    }, delayMs);
  }

  private disposePeer(): void {
    this.inputChannel?.close();
    this.cursorChannel?.close();
    this.inputChannel = null;
    this.cursorChannel = null;
    this.peer?.close();
    this.peer = null;
    this.options.onStream?.(null);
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
