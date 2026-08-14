import {
  applyCloudflareRemoteOffer,
  establishCloudflareDataChannelTransport,
} from './cloudflareRealtimePeer';
import {
  CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED,
  CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
  type CloudflareRealtimeSessionApi,
  type CloudflareRealtimeSource,
  type CloudflareRealtimeState,
  type CloudflareRealtimeDisconnectDiagnostic,
  type RemoteDesktopInputTransport,
  type RemoteDesktopInputHeartbeatReply,
  type RemoteDesktopInputControlReady,
  type RemoteDesktopInputAck,
  type RemoteDesktopInputControlHello,
} from './cloudflareRealtimeProtocol';
import {
  collectCloudflareRealtimePeerStats,
  createCloudflareRealtimeDisconnectDiagnostic,
} from './cloudflareRealtimeDiagnostics';

const RECONNECT_DELAY_MS = 1_500;
const RECONNECT_MAX_DELAY_MS = 15_000;
const SOURCE_RETRY_DELAYS_MS = [0, 300, 750, 1_500, 3_000] as const;
const MISSING_TRACK_RETRY_DELAYS_MS = [250, 750, 1_500, 3_000] as const;
const INPUT_HEARTBEAT_INTERVAL_MS = 1_000;
const INPUT_HEARTBEAT_TIMEOUT_MS = 3_000;
const INPUT_CONTROL_HELLO_RETRY_MS = 1_000;
// Publisher attachment can replace several stale provider sessions on a cold or contended managed
// runtime. Keep this longer than the publisher's exact-viewer retry budget so the source session
// remains stable until the host either acknowledges input or reports a terminal failure.
const INPUT_CONTROL_READY_TIMEOUT_MS = 60_000;

const isMissingPublisherTrackError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const normalized = message.toLowerCase();
  return normalized.includes('not_found_track') || normalized.includes('track not found');
};

export type CloudflareRealtimeViewerOptions = {
  api: CloudflareRealtimeSessionApi;
  correlationId: string;
  createPeer?: (configuration: RTCConfiguration) => RTCPeerConnection;
  getSource: () => Promise<CloudflareRealtimeSource>;
  onCursor?: (cursor: unknown) => void;
  onDisconnectDiagnostic?: (diagnostic: CloudflareRealtimeDisconnectDiagnostic) => void;
  onInputStateChange?: (ready: boolean) => void;
  onPeer?: (peer: RTCPeerConnection | null) => void;
  onSession?: (sessionId: string) => void;
  onStateChange?: (state: CloudflareRealtimeState) => void;
  onStream?: (stream: MediaStream | null) => void;
};

export class CloudflareRealtimeViewer {
  private readonly options: CloudflareRealtimeViewerOptions;
  private readonly createPeer: (configuration: RTCConfiguration) => RTCPeerConnection;
  private peer: RTCPeerConnection | null = null;
  private controlPeer: RTCPeerConnection | null = null;
  private inputChannel: RTCDataChannel | null = null;
  private cursorChannel: RTCDataChannel | null = null;
  private sessionId: string | null = null;
  private controlSessionId: string | null = null;
  private controlPlanePromise: Promise<void> | null = null;
  private reconnectTimer: number | null = null;
  private reconnectPromise: Promise<void> | null = null;
  private connectPromise: Promise<void> | null = null;
  private reconnectAttempt = 0;
  private closed = false;
  private inputHeartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private inputControlHelloTimer: ReturnType<typeof setTimeout> | null = null;
  private inputControlReadyTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingInputHeartbeat: { nonce: string; sentAt: number } | null = null;
  private controlRestartPromise: Promise<void> | null = null;
  private inputHeartbeatSequence = 0;
  private inputControlProtocolEnabled = false;
  private pendingReliableInputAcks = new Map<string, number>();

  private emitDisconnectDiagnostic(
    reason: string,
    options: { delayMs?: number; error?: unknown; peer?: RTCPeerConnection | null } = {}
  ): void {
    const peer = options.peer === undefined ? this.peer : options.peer;
    const diagnostic = createCloudflareRealtimeDisconnectDiagnostic({
      component: 'viewer',
      correlationId: this.options.correlationId,
      reason,
      sessionId: this.sessionId,
      reconnectAttempt: this.reconnectAttempt,
      reconnectDelayMs: options.delayMs,
      peer,
      inputChannel: this.inputChannel,
      error: options.error,
    });
    console.warn('[CloudflareRealtimeViewer] disconnect-diagnostic', diagnostic);
    this.options.onDisconnectDiagnostic?.(diagnostic);
    void collectCloudflareRealtimePeerStats(peer)
      .then(stats => {
        if (Object.keys(stats).length === 0) return;
        const enriched = { ...diagnostic, reason: `${reason}:stats`, stats };
        console.warn('[CloudflareRealtimeViewer] disconnect-diagnostic', enriched);
        this.options.onDisconnectDiagnostic?.(enriched);
      })
      .catch(error =>
        console.warn('[CloudflareRealtimeViewer] disconnect stats collection failed', error)
      );
  }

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
          : viewer.inputChannel?.readyState === 'open' && viewer.inputControlProtocolEnabled
            ? 'open'
            : 'connecting';
      },
      send(payload: string) {
        if (viewer.inputChannel?.readyState !== 'open') {
          throw new Error('Cloudflare Realtime input channel is not open');
        }
        viewer.inputChannel.send(payload);
        if (viewer.inputControlProtocolEnabled) {
          try {
            const packet = JSON.parse(payload) as Record<string, unknown>;
            if (
              typeof packet.inputDebugId === 'string' &&
              packet.type !== 'move' &&
              packet.type !== 'mouseDrag' &&
              packet.type !== 'scroll'
            ) {
              viewer.pendingReliableInputAcks.set(packet.inputDebugId, Date.now());
            }
          } catch {
            // Non-JSON control payloads are not reliable input packets.
          }
        }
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
    this.connectPromise = this.connectWithPublisherRecovery(false).finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async connectWithPublisherRecovery(reconnecting: boolean): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.attemptConnect(reconnecting || attempt > 0);
        return;
      } catch (error) {
        const delayMs = MISSING_TRACK_RETRY_DELAYS_MS[attempt];
        if (!isMissingPublisherTrackError(error) || delayMs == null || this.closed) {
          throw error;
        }
        this.options.onStateChange?.('reconnecting');
        console.warn('[CloudflareRealtimeViewer] Publisher track was stale; refreshing source', {
          attempt: attempt + 1,
          delayMs,
        });
        await this.delay(delayMs);
      }
    }
  }

  private async attemptConnect(reconnecting: boolean): Promise<void> {
    try {
      await this.connectInternal(reconnecting);
    } catch (error) {
      this.emitDisconnectDiagnostic(reconnecting ? 'reconnect-attempt-failed' : 'connect-failed', {
        error,
      });
      const failedSessionId = this.sessionId;
      this.sessionId = null;
      this.disposePeer();
      if (failedSessionId) {
        await this.options.api.closeSession?.(failedSessionId).catch(closeError => {
          console.warn(
            '[CloudflareRealtimeViewer] Failed to close failed viewer session',
            closeError
          );
        });
      }
      throw error;
    }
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
        console.warn(
          '[CloudflareRealtimeViewer] Failed to close abandoned viewer session',
          closeError
        );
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
    this.options.onPeer?.(peer);
    this.watchConnection(peer);
    peer.addEventListener('track', event => {
      if (peer === this.peer) {
        event.track.addEventListener(
          'ended',
          () => {
            // Closing/replacing our own peer also ends its remote track. Ignore that local
            // lifecycle event: reconnecting it creates a second overlapping reconnect loop.
            if (this.closed || peer !== this.peer) {
              return;
            }
            this.emitDisconnectDiagnostic('remote-video-track-ended', { delayMs: 0 });
            this.scheduleReconnect(0, 'remote-video-track-ended');
          },
          { once: true }
        );
        this.options.onStream?.(event.streams[0] ?? new MediaStream([event.track]));
      }
    });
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
    const failedTrack = tracksResponse.tracks.find(
      track => track.errorCode || track.errorDescription
    );
    if (failedTrack) {
      throw new Error(
        failedTrack.errorDescription ||
          failedTrack.errorCode ||
          'Cloudflare Realtime could not subscribe to the publisher video track'
      );
    }
    await applyCloudflareRemoteOffer(this.options.api, peer, session.sessionId, tracksResponse);
    this.options.onStateChange?.('connected');
    this.reconnectAttempt = 0;

    // Video is the viewer readiness boundary. Input and cursor channels are an
    // optional control plane and Cloudflare can reject their negotiation while
    // the subscribed media track remains healthy. Keep that video connected and
    // surface controls when negotiation succeeds instead of tearing down the
    // whole viewer and starting another reconnect loop.
    if (CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED) {
      void this.ensureControlPlane().catch(error => {
        if (!this.closed) {
          console.warn('[CloudflareRealtimeViewer] Control plane setup failed', error);
        }
      });
    }
  }

  private ensureControlPlane(): Promise<void> {
    if (this.controlPlanePromise) return this.controlPlanePromise;
    if (this.controlPeer && this.controlSessionId) return Promise.resolve();
    this.controlPlanePromise = this.establishControlPlane().finally(() => {
      this.controlPlanePromise = null;
    });
    return this.controlPlanePromise;
  }

  private async establishControlPlane(): Promise<void> {
    const session = await this.options.api.createSession({
      correlationId: `${this.options.correlationId}:control`,
      role: 'viewer',
    });
    const peer = this.createPeer({
      bundlePolicy: 'max-bundle',
      iceServers: session.iceServers ?? [{ urls: 'stun:stun.cloudflare.com:3478' }],
    });
    this.controlPeer = peer;
    this.controlSessionId = session.sessionId;
    const sessionId = session.sessionId;
    try {
      // Establish SCTP before registering the real local input channel. Cloudflare can allocate
      // an id for a channel added to a brand-new session, but that source is not subscribable
      // until the peer has an established data transport; publisher attachment then loops on
      // `not_found_track_error`. The follow-up negotiation below advertises the negotiated input
      // channel itself after its provider-local id is known.
      await establishCloudflareDataChannelTransport(this.options.api, peer, sessionId);
      if (peer !== this.controlPeer || sessionId !== this.controlSessionId || this.closed) return;
      const dataResponse = await this.options.api.addDataChannels({
        sessionId,
        dataChannels: [
          { location: 'local', dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL },
        ],
      });
      if (peer !== this.controlPeer || sessionId !== this.controlSessionId || this.closed) return;
      const input = dataResponse.dataChannels.find(channel => channel.location === 'local');
      if (!input) {
        throw new Error('Cloudflare Realtime did not create the remote desktop input channel');
      }
      this.inputChannel = peer.createDataChannel(CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL, {
        negotiated: true,
        id: input.id,
        ordered: true,
      });
      const inputChannel = this.inputChannel;
      inputChannel.addEventListener('message', event => {
        this.handleInputControlMessage(inputChannel, event.data);
      });
      inputChannel.addEventListener('close', () => {
        if (inputChannel === this.inputChannel && !this.closed) {
          void this.restartControlPlane('input-channel-closed');
        }
      });
      inputChannel.addEventListener('error', () => {
        if (inputChannel === this.inputChannel && !this.closed) {
          void this.restartControlPlane('input-channel-error');
        }
      });
      const sendControlHello = () => {
        if (inputChannel !== this.inputChannel || inputChannel.readyState !== 'open') {
          return;
        }
        const hello: RemoteDesktopInputControlHello = {
          type: 'inputControlHello',
          protocolVersion: 2,
          sentAt: Date.now(),
        };
        inputChannel.send(JSON.stringify(hello));
        this.inputControlHelloTimer = globalThis.setTimeout(
          sendControlHello,
          INPUT_CONTROL_HELLO_RETRY_MS
        );
      };
      const startControlHandshake = () => {
        sendControlHello();
        this.inputControlReadyTimer = globalThis.setTimeout(() => {
          if (
            !this.closed &&
            inputChannel === this.inputChannel &&
            inputChannel.readyState === 'open' &&
            !this.inputControlProtocolEnabled
          ) {
            void this.restartControlPlane('input-control-ready-timeout');
          }
        }, INPUT_CONTROL_READY_TIMEOUT_MS);
      };
      if (inputChannel.readyState === 'open') {
        startControlHandshake();
      } else {
        inputChannel.addEventListener('open', startControlHandshake, { once: true });
      }
      // Publish a second browser-authored offer after the negotiated input channel exists. The
      // first offer makes the source peer subscribable; this offer makes the real channel routable.
      await establishCloudflareDataChannelTransport(this.options.api, peer, sessionId, {
        createBootstrapChannel: false,
      });
      if (peer !== this.controlPeer || sessionId !== this.controlSessionId || this.closed) return;
    } catch (error) {
      if (peer === this.controlPeer) this.controlPeer = null;
      if (sessionId === this.controlSessionId) this.controlSessionId = null;
      peer.close();
      await this.options.api.closeSession?.(sessionId).catch(() => undefined);
      throw error;
    }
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

  private clearInputHeartbeat(): void {
    if (this.inputHeartbeatTimer != null) {
      globalThis.clearTimeout(this.inputHeartbeatTimer);
      this.inputHeartbeatTimer = null;
    }
    this.pendingInputHeartbeat = null;
  }

  private startInputHeartbeat(channel: RTCDataChannel): void {
    this.clearInputHeartbeat();
    const tick = () => {
      if (this.closed || channel !== this.inputChannel || channel.readyState !== 'open') {
        return;
      }
      const now = Date.now();
      const pending = this.pendingInputHeartbeat;
      const oldestPendingInputAckAt = Math.min(...this.pendingReliableInputAcks.values());
      if (
        Number.isFinite(oldestPendingInputAckAt) &&
        now - oldestPendingInputAckAt >= INPUT_HEARTBEAT_TIMEOUT_MS
      ) {
        console.warn('[CloudflareRealtimeViewer] Reliable input acknowledgement timed out', {
          correlationId: this.options.correlationId,
          controlSessionId: this.controlSessionId,
          oldestAckAgeMs: now - oldestPendingInputAckAt,
          pendingAckCount: this.pendingReliableInputAcks.size,
          bufferedAmount: channel.bufferedAmount,
        });
        void this.restartControlPlane('input-ack-timeout');
        return;
      }
      if (pending && now - pending.sentAt >= INPUT_HEARTBEAT_TIMEOUT_MS) {
        console.warn('[CloudflareRealtimeViewer] Input heartbeat timed out', {
          correlationId: this.options.correlationId,
          controlSessionId: this.controlSessionId,
          heartbeatAgeMs: now - pending.sentAt,
          bufferedAmount: channel.bufferedAmount,
        });
        void this.restartControlPlane('input-heartbeat-timeout');
        return;
      }
      if (!pending) {
        const heartbeat = {
          type: 'inputPing' as const,
          nonce: `${now.toString(36)}-${++this.inputHeartbeatSequence}`,
          sentAt: now,
        };
        try {
          channel.send(JSON.stringify(heartbeat));
          this.pendingInputHeartbeat = heartbeat;
        } catch (error) {
          console.warn('[CloudflareRealtimeViewer] Input heartbeat send failed', error);
          void this.restartControlPlane('input-heartbeat-send-failed');
          return;
        }
      }
      this.inputHeartbeatTimer = globalThis.setTimeout(tick, INPUT_HEARTBEAT_INTERVAL_MS);
    };
    tick();
  }

  private handleInputControlMessage(channel: RTCDataChannel, value: unknown): void {
    if (channel !== this.inputChannel || typeof value !== 'string' || value === 'ack') {
      return;
    }
    let message:
      | RemoteDesktopInputHeartbeatReply
      | RemoteDesktopInputControlReady
      | RemoteDesktopInputAck
      | { type?: unknown };
    try {
      message = JSON.parse(value) as
        | RemoteDesktopInputHeartbeatReply
        | RemoteDesktopInputControlReady
        | RemoteDesktopInputAck
        | { type?: unknown };
    } catch {
      return;
    }
    if (
      message.type === 'inputControlReady' &&
      (message as RemoteDesktopInputControlReady).protocolVersion >= 2 &&
      channel.readyState === 'open'
    ) {
      if (this.inputControlReadyTimer != null) {
        globalThis.clearTimeout(this.inputControlReadyTimer);
        this.inputControlReadyTimer = null;
      }
      if (this.inputControlHelloTimer != null) {
        globalThis.clearTimeout(this.inputControlHelloTimer);
        this.inputControlHelloTimer = null;
      }
      this.inputControlProtocolEnabled = true;
      this.options.onInputStateChange?.(true);
      console.info('[CloudflareRealtimeViewer] Input heartbeat protocol enabled', {
        correlationId: this.options.correlationId,
        controlSessionId: this.controlSessionId,
        protocolVersion: (message as RemoteDesktopInputControlReady).protocolVersion,
      });
      this.startInputHeartbeat(channel);
      return;
    }
    if (message.type === 'inputAck') {
      const ack = message as RemoteDesktopInputAck;
      if (typeof ack.inputDebugId === 'string') {
        this.pendingReliableInputAcks.delete(ack.inputDebugId);
      }
      if (ack.status === 'dropped-stale') {
        console.warn('[CloudflareRealtimeViewer] Host dropped stale reliable input', {
          correlationId: this.options.correlationId,
          inputDebugId: ack.inputDebugId,
          seq: ack.seq,
          hostReceivedAt: ack.hostReceivedAt,
        });
      }
      return;
    }
    if (
      message.type === 'inputPong' &&
      typeof (message as RemoteDesktopInputHeartbeatReply).nonce === 'string' &&
      this.pendingInputHeartbeat?.nonce === (message as RemoteDesktopInputHeartbeatReply).nonce
    ) {
      this.pendingInputHeartbeat = null;
    }
  }

  private restartControlPlane(reason: string): Promise<void> {
    if (this.controlRestartPromise) {
      return this.controlRestartPromise;
    }
    this.controlRestartPromise = (async () => {
      const controlSessionId = this.controlSessionId;
      this.clearInputHeartbeat();
      this.emitDisconnectDiagnostic(reason, { peer: this.controlPeer });
      this.disposeControlPlane();
      if (controlSessionId) {
        await this.options.api.closeSession?.(controlSessionId).catch(error => {
          console.warn('[CloudflareRealtimeViewer] Failed to close stale control session', error);
        });
      }
      if (!this.closed) {
        await this.ensureControlPlane();
      }
    })().finally(() => {
      this.controlRestartPromise = null;
    });
    return this.controlRestartPromise;
  }

  private watchConnection(peer: RTCPeerConnection): void {
    peer.addEventListener('connectionstatechange', () => {
      if (peer !== this.peer || this.closed) {
        return;
      }
      if (peer.connectionState === 'connected') {
        this.options.onStateChange?.('connected');
      } else if (peer.connectionState === 'failed') {
        this.emitDisconnectDiagnostic('peer-connection-failed', { delayMs: 0, peer });
        this.scheduleReconnect(0, 'peer-connection-failed');
      } else if (peer.connectionState === 'disconnected') {
        this.emitDisconnectDiagnostic('peer-connection-disconnected', {
          delayMs: RECONNECT_DELAY_MS,
          peer,
        });
        this.scheduleReconnect(RECONNECT_DELAY_MS, 'peer-connection-disconnected');
      }
    });
  }

  private scheduleReconnect(delayMs?: number, reason = 'reconnect-retry'): void {
    if (this.reconnectTimer != null || this.closed) {
      return;
    }
    this.options.onStateChange?.('reconnecting');
    const retryDelayMs =
      delayMs ?? Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_DELAY_MS * 2 ** this.reconnectAttempt);
    if (reason === 'reconnect-retry') {
      this.emitDisconnectDiagnostic(reason, { delayMs: retryDelayMs });
    }
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.reconnectPromise || this.connectPromise || this.closed) {
        return;
      }
      this.reconnectPromise = this.connectWithPublisherRecovery(true)
        .catch(error => {
          console.warn('[CloudflareRealtimeViewer] Reconnect failed', error);
          this.reconnectAttempt += 1;
          this.scheduleReconnect(undefined, 'reconnect-retry');
        })
        .finally(() => {
          this.reconnectPromise = null;
        });
    }, retryDelayMs);
  }

  private disposePeer(): void {
    const peer = this.peer;
    this.peer = null;
    peer?.close();
    this.options.onPeer?.(null);
    this.options.onStream?.(null);
  }

  private disposeControlPlane(): void {
    if (this.inputControlHelloTimer != null) {
      globalThis.clearTimeout(this.inputControlHelloTimer);
      this.inputControlHelloTimer = null;
    }
    if (this.inputControlReadyTimer != null) {
      globalThis.clearTimeout(this.inputControlReadyTimer);
      this.inputControlReadyTimer = null;
    }
    this.clearInputHeartbeat();
    this.inputControlProtocolEnabled = false;
    this.options.onInputStateChange?.(false);
    this.pendingReliableInputAcks.clear();
    this.inputChannel?.close();
    this.cursorChannel?.close();
    this.inputChannel = null;
    this.cursorChannel = null;
    this.controlPeer?.close();
    this.controlPeer = null;
    this.controlSessionId = null;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.reconnectAttempt = 0;
    if (this.reconnectTimer != null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const sessionId = this.sessionId;
    const controlSessionId = this.controlSessionId;
    this.sessionId = null;
    this.disposePeer();
    this.disposeControlPlane();
    await Promise.all(
      [sessionId, controlSessionId]
        .filter((value): value is string => Boolean(value))
        .map(value => this.options.api.closeSession?.(value))
    );
    this.options.onStateChange?.('closed');
  }
}
