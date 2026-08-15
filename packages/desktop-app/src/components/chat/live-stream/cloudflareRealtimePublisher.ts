import {
  establishCloudflareDataChannelTransport,
  waitForCloudflareIceGathering,
} from './cloudflareRealtimePeer';
import {
  CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED,
  CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK,
  type CloudflareRealtimeSessionApi,
  type CloudflareRealtimeSource,
  type CloudflareRealtimeState,
  type CloudflareRealtimeDisconnectDiagnostic,
  type RemoteDesktopInputPacket,
  type RemoteDesktopInputAck,
  type RemoteDesktopInputHeartbeat,
  type RemoteDesktopInputHeartbeatReply,
  type RemoteDesktopInputControlReady,
  type RemoteDesktopInputControlHello,
} from './cloudflareRealtimeProtocol';
import {
  collectCloudflareRealtimePeerStats,
  createCloudflareRealtimeDisconnectDiagnostic,
} from './cloudflareRealtimeDiagnostics';

const RECONNECT_DELAY_MS = 1_500;
const VOLATILE_INPUT_MAX_AGE_MS = 2_000;
const RELIABLE_INPUT_MAX_AGE_MS = 3_000;
// Exact viewer ids change across reconnects. Keep enough independent input peers for real
// concurrent viewers, but never let abandoned/reconnecting viewers exhaust Chromium's global
// RTCPeerConnection limit and disable input for every subsequent stream.
const MAX_VIEWER_INPUT_TRANSPORTS = 8;

type ViewerInputTransport = {
  channel: RTCDataChannel;
  dispatchTail: Promise<void>;
  peer: RTCPeerConnection;
  sessionId: string;
};

const getPacketAgeMs = (packet: RemoteDesktopInputPacket, now = Date.now()): number | null => {
  const sentAt =
    typeof packet.clientSentAtEpochMs === 'number'
      ? packet.clientSentAtEpochMs
      : typeof packet.sentAt === 'number'
        ? packet.sentAt
        : null;
  return sentAt === null || !Number.isFinite(sentAt) ? null : Math.max(0, now - sentAt);
};

const getPacketMaxAgeMs = (packet: RemoteDesktopInputPacket): number =>
  packet.type === 'move' || packet.type === 'mouseDrag' || packet.type === 'scroll'
    ? VOLATILE_INPUT_MAX_AGE_MS
    : RELIABLE_INPUT_MAX_AGE_MS;

export type CloudflareRealtimePublisherOptions = {
  api: CloudflareRealtimeSessionApi;
  correlationId: string;
  createPeer?: (configuration: RTCConfiguration) => RTCPeerConnection;
  onInput: (packet: RemoteDesktopInputPacket, viewerSessionId: string) => Promise<void>;
  onDisconnectDiagnostic?: (diagnostic: CloudflareRealtimeDisconnectDiagnostic) => void;
  onPublished?: (source: CloudflareRealtimeSource) => Promise<void> | void;
  onStateChange?: (state: CloudflareRealtimeState) => void;
};

export class CloudflareRealtimePublisher {
  private readonly options: CloudflareRealtimePublisherOptions;
  private readonly createPeer: (configuration: RTCConfiguration) => RTCPeerConnection;
  private peer: RTCPeerConnection | null = null;
  private controlPeer: RTCPeerConnection | null = null;
  private mediaStream: MediaStream | null = null;
  private sessionId: string | null = null;
  private controlSessionId: string | null = null;
  private cursorChannel: RTCDataChannel | null = null;
  private inputTransports = new Map<string, ViewerInputTransport>();
  private inputChannelAttachments = new Map<string, Promise<void>>();
  private inputAttachmentTail: Promise<void> = Promise.resolve();
  private controlPlanePromise: Promise<void> | null = null;
  private connectPromise: Promise<CloudflareRealtimeSource> | null = null;
  private reconnectTimer: number | null = null;
  private closed = false;
  private reconnectAttempt = 0;

  private emitDisconnectDiagnostic(
    reason: string,
    options: { delayMs?: number; error?: unknown; peer?: RTCPeerConnection | null } = {}
  ): void {
    const peer = options.peer === undefined ? this.peer : options.peer;
    const videoTrack = this.mediaStream?.getVideoTracks()[0] ?? null;
    const diagnostic = createCloudflareRealtimeDisconnectDiagnostic({
      component: 'publisher',
      correlationId: this.options.correlationId,
      reason,
      sessionId: this.sessionId,
      reconnectAttempt: this.reconnectAttempt,
      reconnectDelayMs: options.delayMs,
      peer,
      mediaTrack: videoTrack,
      error: options.error,
    });
    console.warn('[CloudflareRealtimePublisher] disconnect-diagnostic', diagnostic);
    this.options.onDisconnectDiagnostic?.(diagnostic);
    void collectCloudflareRealtimePeerStats(peer)
      .then(stats => {
        if (Object.keys(stats).length === 0) return;
        const enriched = { ...diagnostic, reason: `${reason}:stats`, stats };
        console.warn('[CloudflareRealtimePublisher] disconnect-diagnostic', enriched);
        this.options.onDisconnectDiagnostic?.(enriched);
      })
      .catch(error =>
        console.warn('[CloudflareRealtimePublisher] disconnect stats collection failed', error)
      );
  }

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
      // A remote desktop is a text-heavy primary surface, not camera video. Cloudflare's
      // automatic simulcast selection repeatedly pinned otherwise healthy viewers to the
      // 360x225 or 720x450 layers even when the 1440x900 source and network were healthy.
      // Publish one deterministic full-resolution encoding; the SFU still fans that single
      // source out to every viewer without letting per-viewer layer selection blur the desktop.
      sendEncodings: [{ maxBitrate: 12_000_000, maxFramerate: 30 }],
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
    const source = {
      publisherSessionId: session.sessionId,
      videoTrackName: CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK,
    };
    await this.options.onPublished?.(source);
    this.reconnectAttempt = 0;
    this.options.onStateChange?.('connected');
    // Video publication is the readiness boundary. Cloudflare can transiently
    // reject the follow-up data-channel transport even though the media track is
    // already live and discoverable. Do not discard that working publisher or
    // block every viewer while the optional control plane recovers.
    if (CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED) {
      void this.ensureControlPlane().catch(error => {
        if (!this.closed) {
          console.warn('[CloudflareRealtimePublisher] Control plane setup failed', error);
        }
      });
    }
    return source;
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
      role: 'publisher',
    });
    const peer = this.createPeer({
      bundlePolicy: 'max-bundle',
      iceServers: session.iceServers ?? [{ urls: 'stun:stun.cloudflare.com:3478' }],
    });
    this.controlPeer = peer;
    this.controlSessionId = session.sessionId;
    const sessionId = session.sessionId;
    try {
      await establishCloudflareDataChannelTransport(this.options.api, peer, sessionId);
      if (peer !== this.controlPeer || sessionId !== this.controlSessionId || this.closed) return;
      const cursorResponse = await this.options.api.addDataChannels({
        sessionId,
        dataChannels: [
          { location: 'local', dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL },
        ],
      });
      if (peer !== this.controlPeer || sessionId !== this.controlSessionId || this.closed) return;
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
    } catch (error) {
      if (peer === this.controlPeer) this.controlPeer = null;
      if (sessionId === this.controlSessionId) this.controlSessionId = null;
      peer.close();
      await this.options.api.closeSession?.(sessionId).catch(() => undefined);
      throw error;
    }
  }

  async attachViewerInput(viewerSessionId: string, sourceDataChannelId?: number): Promise<void> {
    const pending = this.inputChannelAttachments.get(viewerSessionId);
    if (pending) return pending;
    // Cloudflare attachment retries for multiple reconnecting viewer ids used to construct peers
    // concurrently. Chromium retains recently closed peers long enough for that burst to hit its
    // process-wide limit. Serialize creation while preserving per-viewer deduplication.
    const attachment = this.inputAttachmentTail
      .catch(() => undefined)
      .then(() => this.attachViewerInputInternal(viewerSessionId, sourceDataChannelId))
      .finally(() => {
        if (this.inputChannelAttachments.get(viewerSessionId) === attachment) {
          this.inputChannelAttachments.delete(viewerSessionId);
        }
      });
    this.inputChannelAttachments.set(viewerSessionId, attachment);
    this.inputAttachmentTail = attachment.catch(() => undefined);
    return attachment;
  }

  private disposeViewerInput(viewerSessionId: string, expected?: ViewerInputTransport): void {
    const transport = this.inputTransports.get(viewerSessionId);
    if (!transport || (expected && transport !== expected)) {
      return;
    }
    this.inputTransports.delete(viewerSessionId);
    transport.channel.close();
    transport.peer.close();
    void this.options.api.closeSession?.(transport.sessionId).catch(() => undefined);
  }

  private async attachViewerInputInternal(
    viewerSessionId: string,
    sourceDataChannelId?: number
  ): Promise<void> {
    for (const [candidateSessionId, candidate] of [...this.inputTransports]) {
      if (
        candidate.channel.readyState === 'closed' ||
        candidate.peer.connectionState === 'closed' ||
        candidate.peer.connectionState === 'failed'
      ) {
        this.disposeViewerInput(candidateSessionId, candidate);
      }
    }
    const existingTransport = this.inputTransports.get(viewerSessionId);
    if (existingTransport?.channel.readyState === 'open') {
      return;
    }
    if (existingTransport) {
      this.disposeViewerInput(viewerSessionId, existingTransport);
    }
    while (this.inputTransports.size >= MAX_VIEWER_INPUT_TRANSPORTS) {
      const oldest = this.inputTransports.entries().next().value as
        | [string, ViewerInputTransport]
        | undefined;
      if (!oldest) break;
      this.disposeViewerInput(oldest[0], oldest[1]);
    }
    // A negotiated SCTP stream id is unique only within one peer connection.
    // Cloudflare viewers commonly expose the same local input id, so sharing a
    // single publisher control peer eventually collides and makes every newly
    // opened stream non-interactive. Give each viewer its own small data-only
    // transport while keeping the cursor channel on the shared control plane.
    const session = await this.options.api.createSession({
      correlationId: `${this.options.correlationId}:input:${viewerSessionId}`,
      role: 'publisher',
    });
    const peer = this.createPeer({
      bundlePolicy: 'max-bundle',
      iceServers: session.iceServers ?? [{ urls: 'stun:stun.cloudflare.com:3478' }],
    });
    let transport: ViewerInputTransport | null = null;
    try {
      // Establish the SCTP association before adding the remote subscription. Cloudflare does not
      // return a negotiated id from /datachannels/new for a brand-new publisher peer whose data
      // transport has not been established yet. Once the shared SCTP m-line exists, negotiated
      // channels can be created by id without another SDP exchange. Do not ask the provider to
      // wait for subscriber acknowledgement here: the viewer cannot acknowledge until this
      // subscription returns the id used to create the publisher-side negotiated channel.
      await establishCloudflareDataChannelTransport(this.options.api, peer, session.sessionId);
      const response = await this.options.api.addDataChannels({
        sessionId: session.sessionId,
        dataChannels: [
          {
            location: 'remote',
            sessionId: viewerSessionId,
            dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
          },
        ],
      });
      const descriptor = response.dataChannels[0];
      if (!descriptor) {
        throw new Error('Cloudflare Realtime did not attach the viewer input channel');
      }
      const rawDescriptorId = (descriptor as { id?: unknown }).id;
      const responseId =
        typeof rawDescriptorId === 'number'
          ? rawDescriptorId
          : typeof rawDescriptorId === 'string' && rawDescriptorId.trim() !== ''
            ? Number(rawDescriptorId)
            : Number.NaN;
      const negotiatedId = responseId;
      if (
        typeof negotiatedId !== 'number' ||
        !Number.isInteger(negotiatedId) ||
        negotiatedId < 0 ||
        negotiatedId > 65_534
      ) {
        throw new Error('Cloudflare Realtime returned an invalid viewer input channel id');
      }
      if (
        typeof sourceDataChannelId === 'number' &&
        Number.isInteger(sourceDataChannelId) &&
        sourceDataChannelId !== negotiatedId
      ) {
        console.warn('[CloudflareRealtimePublisher] Using publisher-local input channel id', {
          viewerSessionId,
          sourceDataChannelId,
          negotiatedId,
        });
      }
      const channel = peer.createDataChannel(CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL, {
        negotiated: true,
        id: negotiatedId,
        ordered: true,
      });
      // The bootstrap offer establishes SCTP so Cloudflare can allocate the publisher-local
      // stream id, but it cannot advertise a negotiated channel that did not exist yet. Publish
      // one follow-up offer after creating the real channel; otherwise both endpoints can report
      // `open` while control hellos are never routed to the publisher.
      await establishCloudflareDataChannelTransport(this.options.api, peer, session.sessionId, {
        createBootstrapChannel: false,
      });
      transport = {
        channel,
        dispatchTail: Promise.resolve(),
        peer,
        sessionId: session.sessionId,
      };
      this.inputTransports.set(viewerSessionId, transport);
    } catch (error) {
      peer.close();
      await this.options.api.closeSession?.(session.sessionId).catch(() => undefined);
      throw error;
    }
    if (!transport) {
      throw new Error('Cloudflare Realtime viewer input transport was not created');
    }
    const { channel } = transport;
    const acknowledgeChannel = (): void => {
      if (channel.readyState === 'open') {
        channel.send('ack');
        const ready: RemoteDesktopInputControlReady = {
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        };
        channel.send(JSON.stringify(ready));
      }
    };
    if (channel.readyState === 'open') {
      acknowledgeChannel();
    } else {
      channel.addEventListener('open', acknowledgeChannel, { once: true });
    }
    channel.addEventListener('message', event => {
      try {
        const packet = JSON.parse(String(event.data)) as RemoteDesktopInputPacket;
        if (
          packet.type === 'inputControlHello' &&
          (packet as RemoteDesktopInputControlHello).protocolVersion >= 2
        ) {
          const ready: RemoteDesktopInputControlReady = {
            type: 'inputControlReady',
            protocolVersion: 2,
            heartbeatIntervalMs: 1_000,
            heartbeatTimeoutMs: 3_000,
          };
          if (channel.readyState === 'open') {
            channel.send(JSON.stringify(ready));
          }
          return;
        }
        if (
          packet.type === 'inputPing' &&
          typeof (packet as RemoteDesktopInputHeartbeat).nonce === 'string' &&
          typeof (packet as RemoteDesktopInputHeartbeat).sentAt === 'number'
        ) {
          const heartbeat = packet as RemoteDesktopInputHeartbeat;
          const reply: RemoteDesktopInputHeartbeatReply = {
            type: 'inputPong',
            nonce: heartbeat.nonce,
            sentAt: heartbeat.sentAt,
            hostReceivedAt: Date.now(),
          };
          if (channel.readyState === 'open') {
            channel.send(JSON.stringify(reply));
          }
          return;
        }
        const hostReceivedAt = Date.now();
        const packetAgeMs = getPacketAgeMs(packet, hostReceivedAt);
        if (packetAgeMs !== null && packetAgeMs > getPacketMaxAgeMs(packet)) {
          console.warn('[CloudflareRealtimePublisher] Dropping stale remote desktop input', {
            viewerSessionId,
            type: packet.type,
            seq: packet.seq,
            inputDebugId: packet.inputDebugId,
            packetAgeMs,
          });
          const ack: RemoteDesktopInputAck = {
            type: 'inputAck',
            status: 'dropped-stale',
            hostReceivedAt,
            ...(typeof packet.inputDebugId === 'string'
              ? { inputDebugId: packet.inputDebugId }
              : {}),
            ...(typeof packet.seq === 'number' ? { seq: packet.seq } : {}),
          };
          if (channel.readyState === 'open') {
            channel.send(JSON.stringify(ack));
          }
          return;
        }
        // RTCDataChannel preserves message order, but invoking the async HID dispatcher
        // concurrently destroys that guarantee. Mobile keyboards commonly emit one `type`
        // packet per character, so overlapping dispatches can drop/reorder a fast phrase and
        // race Backspace/Return behind printable text. Keep one promise tail per viewer so
        // reliable input reaches the OS in wire order. Volatile pointer work resolves without
        // waiting for the native helper and therefore does not accumulate behind movement.
        const dispatch = transport.dispatchTail
          .catch(() => {
            // A failed action must not poison later input for this viewer.
          })
          .then(() => this.options.onInput(packet, viewerSessionId));
        transport.dispatchTail = dispatch.catch(() => {
          // Keep the serialized tail fulfilled while handling the original rejection below.
        });
        void dispatch.then(
          () => {
            const ack: RemoteDesktopInputAck = {
              type: 'inputAck',
              status: 'accepted',
              hostReceivedAt,
              ...(typeof packet.inputDebugId === 'string'
                ? { inputDebugId: packet.inputDebugId }
                : {}),
              ...(typeof packet.seq === 'number' ? { seq: packet.seq } : {}),
            };
            if (channel.readyState === 'open') {
              channel.send(JSON.stringify(ack));
            }
          },
          error => {
            console.warn('[CloudflareRealtimePublisher] Input dispatch failed', {
              viewerSessionId,
              type: packet.type,
              seq: packet.seq,
              inputDebugId: packet.inputDebugId,
              error,
            });
          }
        );
      } catch (error) {
        console.warn('[CloudflareRealtimePublisher] Invalid input packet', error);
      }
    });
    channel.addEventListener('close', () => {
      this.disposeViewerInput(viewerSessionId, transport);
    });
    await new Promise<void>((resolve, reject) => {
      if (channel.readyState === 'open') {
        resolve();
        return;
      }
      const timeout = globalThis.setTimeout(() => {
        cleanup();
        this.disposeViewerInput(viewerSessionId, transport);
        reject(new Error('Cloudflare Realtime viewer input channel did not open'));
      }, 5_000);
      const cleanup = () => {
        globalThis.clearTimeout(timeout);
        channel.removeEventListener('open', handleOpen);
        channel.removeEventListener('close', handleClose);
        channel.removeEventListener('error', handleError);
      };
      const handleOpen = () => {
        cleanup();
        resolve();
      };
      const handleClose = () => {
        cleanup();
        reject(new Error('Cloudflare Realtime viewer input channel closed before opening'));
      };
      const handleError = () => {
        cleanup();
        reject(new Error('Cloudflare Realtime viewer input channel failed before opening'));
      };
      channel.addEventListener('open', handleOpen, { once: true });
      channel.addEventListener('close', handleClose, { once: true });
      channel.addEventListener('error', handleError, { once: true });
    });
  }

  hasViewerInput(viewerSessionId: string): boolean {
    return this.inputTransports.get(viewerSessionId)?.channel.readyState === 'open';
  }

  pruneViewerInputs(activeViewerSessionIds: ReadonlySet<string>): void {
    for (const viewerSessionId of [...this.inputTransports.keys()]) {
      if (!activeViewerSessionIds.has(viewerSessionId)) {
        this.disposeViewerInput(viewerSessionId);
      }
    }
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

  private scheduleReconnect(delayMs: number, reason = 'reconnect-retry'): void {
    if (this.reconnectTimer != null || this.closed) {
      return;
    }
    this.options.onStateChange?.('reconnecting');
    if (reason === 'reconnect-retry') {
      this.emitDisconnectDiagnostic(reason, { delayMs });
    }
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connectInternal(true).catch(error => {
        console.warn('[CloudflareRealtimePublisher] Reconnect failed', error);
        this.reconnectAttempt += 1;
        this.emitDisconnectDiagnostic('reconnect-attempt-failed', {
          delayMs: RECONNECT_DELAY_MS,
          error,
        });
        this.scheduleReconnect(RECONNECT_DELAY_MS, 'reconnect-retry');
      });
    }, delayMs);
  }

  private disposePeer(): void {
    this.peer?.close();
    this.peer = null;
  }

  private disposeControlPlane(): void {
    this.cursorChannel?.close();
    this.cursorChannel = null;
    for (const viewerSessionId of [...this.inputTransports.keys()]) {
      this.disposeViewerInput(viewerSessionId);
    }
    this.controlPeer?.close();
    this.controlPeer = null;
    this.controlSessionId = null;
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer != null) {
      window.clearTimeout(this.reconnectTimer);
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
