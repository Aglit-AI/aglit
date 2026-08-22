import {
  establishCloudflareDataChannelTransport,
  renegotiateCloudflareDataChannelTransport,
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
  type RemoteDesktopInputControlState,
  type RemoteDesktopInputTakeControl,
} from './cloudflareRealtimeProtocol';
import { uniqueRemoteDesktopViewerEmails } from './remoteDesktopConnectedAccounts';
import {
  nextRemoteDesktopControlOwner,
  viewerHasRemoteDesktopControl,
  viewerReclaimsRemoteDesktopControlOnHello,
} from './remoteDesktopInputControl';
import {
  collectCloudflareRealtimePeerStats,
  createCloudflareRealtimeDisconnectDiagnostic,
} from './cloudflareRealtimeDiagnostics';
import { CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS } from './cloudflareRealtimeReconnectPolicy';

const RECONNECT_DELAY_MS = 1_500;
const RELIABLE_INPUT_MAX_AGE_MS = 3_000;
// Keep enough independent input channels for real concurrent viewers without allowing abandoned
// viewer ids to accumulate forever on the durable publisher peer.
const MAX_VIEWER_INPUT_TRANSPORTS = 8;

type ViewerInputTransport = {
  active: boolean;
  channel: RTCDataChannel;
  dispatchTail: Promise<void>;
};

type PendingVolatileInput = {
  packet: RemoteDesktopInputPacket;
  viewerSessionId: string;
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

const isVolatileRemoteDesktopInput = (type: unknown): boolean =>
  type === 'move' || type === 'mouseDrag' || type === 'scroll';

const getPacketMaxAgeMs = (packet: RemoteDesktopInputPacket): number =>
  isVolatileRemoteDesktopInput(packet.type) ? Number.POSITIVE_INFINITY : RELIABLE_INPUT_MAX_AGE_MS;

const getVolatileInputCoalesceKey = (
  viewerSessionId: string,
  type: RemoteDesktopInputPacket['type']
): string => `${viewerSessionId}\0${type}`;

const SLOW_INPUT_RELAY_LOG_MS = 250;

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
  private mediaStream: MediaStream | null = null;
  private sessionId: string | null = null;
  private cursorChannel: RTCDataChannel | null = null;
  private inputTransports = new Map<string, ViewerInputTransport>();
  private inputChannelAttachments = new Map<string, Promise<void>>();
  private inputAttachmentTail: Promise<void> = Promise.resolve();
  private volatileInputInFlight = new Set<string>();
  private volatileInputPending = new Map<string, PendingVolatileInput>();
  private viewerEmails = new Map<string, string>();
  private inputOwnerViewerSessionId: string | null = null;
  private inputOwnerEmail: string | null = null;
  private lastNotControllerLogAt = new Map<string, number>();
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
    // Establish the shared peer's SCTP transport before its one media negotiation. Calling the
    // transport-establish endpoint after video is live is a second establishment and Cloudflare
    // rejects that combined SDP with decoding_error.
    if (CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED) {
      await this.ensureControlPlane();
    }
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
    // Cursor, viewer input, and video now share this one durable peer/session.
    return source;
  }

  private ensureControlPlane(): Promise<void> {
    if (this.controlPlanePromise) return this.controlPlanePromise;
    if (this.cursorChannel) return Promise.resolve();
    this.controlPlanePromise = this.establishControlPlane().finally(() => {
      this.controlPlanePromise = null;
    });
    return this.controlPlanePromise;
  }

  private async establishControlPlane(): Promise<void> {
    const peer = this.peer;
    const sessionId = this.sessionId;
    if (!peer || !sessionId || this.closed) {
      throw new Error('Cloudflare Realtime visual publisher is not connected');
    }
    try {
      await establishCloudflareDataChannelTransport(this.options.api, peer, sessionId);
      if (peer !== this.peer || sessionId !== this.sessionId || this.closed) return;
      const cursorResponse = await this.options.api.addDataChannels({
        sessionId,
        dataChannels: [
          { location: 'local', dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL },
        ],
      });
      if (peer !== this.peer || sessionId !== this.sessionId || this.closed) return;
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
      await renegotiateCloudflareDataChannelTransport(this.options.api, peer, sessionId);
    } catch (error) {
      this.cursorChannel?.close();
      this.cursorChannel = null;
      throw error;
    }
  }

  async attachViewerInput(viewerSessionId: string, sourceDataChannelId?: number): Promise<void> {
    const pending = this.inputChannelAttachments.get(viewerSessionId);
    if (pending) return pending;
    // SDP mutations on one shared peer must be serialized. Preserve per-viewer deduplication too.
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

  private pruneClosedViewerInputs(): void {
    for (const [candidateSessionId, candidate] of [...this.inputTransports]) {
      if (candidate.channel.readyState === 'closed') {
        this.disposeViewerInput(candidateSessionId, candidate);
      }
    }
  }

  private inputControlSnapshot(viewerSessionId?: string): Record<string, unknown> {
    const liveOwnerViewerSessionId =
      this.inputOwnerViewerSessionId && this.inputTransports.has(this.inputOwnerViewerSessionId)
        ? this.inputOwnerViewerSessionId
        : null;
    return {
      correlationId: this.options.correlationId,
      sessionId: this.sessionId,
      liveViewers: this.inputTransports.size,
      ownerEmail: this.inputOwnerEmail,
      ownerViewerSessionId: this.inputOwnerViewerSessionId,
      liveOwnerViewerSessionId,
      connectedEmails: uniqueRemoteDesktopViewerEmails([...this.viewerEmails.values()]),
      ...(viewerSessionId
        ? {
            viewerSessionId,
            viewerEmail: this.viewerEmails.get(viewerSessionId) ?? null,
            channelState: this.inputTransports.get(viewerSessionId)?.channel.readyState ?? null,
          }
        : {}),
    };
  }

  private liveOwnerViewerSessionId(): string | null {
    if (
      this.inputOwnerViewerSessionId &&
      this.inputTransports.has(this.inputOwnerViewerSessionId)
    ) {
      return this.inputOwnerViewerSessionId;
    }
    if (this.inputOwnerViewerSessionId) {
      console.warn('[CloudflareRealtimePublisher] Clearing stale input owner session', {
        ...this.inputControlSnapshot(),
        staleOwnerViewerSessionId: this.inputOwnerViewerSessionId,
      });
      this.inputOwnerViewerSessionId = null;
    }
    return null;
  }

  private disposeViewerInput(viewerSessionId: string, expected?: ViewerInputTransport): void {
    const transport = this.inputTransports.get(viewerSessionId);
    if (!transport || (expected && transport !== expected)) {
      return;
    }
    const wasOwner = this.inputOwnerViewerSessionId === viewerSessionId;
    this.inputTransports.delete(viewerSessionId);
    this.viewerEmails.delete(viewerSessionId);
    this.clearVolatileInputCoalesce(viewerSessionId);
    this.lastNotControllerLogAt.delete(viewerSessionId);
    transport.active = false;
    transport.channel.close();
    if (wasOwner) {
      const nextOwner = nextRemoteDesktopControlOwner({
        previousOwnerEmail: this.inputOwnerEmail,
        previousOwnerViewerSessionId: viewerSessionId,
        remainingViewerSessionIds: [...this.inputTransports.keys()],
        viewerEmails: this.viewerEmails,
      });
      this.inputOwnerViewerSessionId = nextOwner.ownerViewerSessionId;
      this.inputOwnerEmail = nextOwner.ownerEmail;
    }
    console.info('[CloudflareRealtimePublisher] Viewer input detached', {
      ...this.inputControlSnapshot(),
      detachedViewerSessionId: viewerSessionId,
      wasOwner,
    });
    this.broadcastInputControlState();
  }

  private rememberViewerEmail(viewerSessionId: string, email: unknown): void {
    const normalized =
      typeof email === 'string' && email.includes('@') ? email.trim().toLowerCase() : null;
    if (normalized) {
      this.viewerEmails.set(viewerSessionId, normalized);
    }
  }

  private clearVolatileInputCoalesce(viewerSessionId: string): void {
    for (const key of [...this.volatileInputPending.keys()]) {
      if (key === viewerSessionId || key.startsWith(`${viewerSessionId}\0`)) {
        this.volatileInputPending.delete(key);
      }
    }
    for (const key of [...this.volatileInputInFlight]) {
      if (key === viewerSessionId || key.startsWith(`${viewerSessionId}\0`)) {
        this.volatileInputInFlight.delete(key);
      }
    }
  }

  private flushVolatileInput(coalesceKey: string): Promise<void> {
    if (this.volatileInputInFlight.has(coalesceKey)) {
      return Promise.resolve();
    }
    const pending = this.volatileInputPending.get(coalesceKey);
    if (!pending || this.closed) {
      this.volatileInputPending.delete(coalesceKey);
      return Promise.resolve();
    }
    this.volatileInputPending.delete(coalesceKey);
    this.volatileInputInFlight.add(coalesceKey);
    const { packet, viewerSessionId } = pending;
    return Promise.resolve(this.options.onInput(packet, viewerSessionId))
      .catch(error => {
        console.warn('[CloudflareRealtimePublisher] Input dispatch failed', {
          viewerSessionId,
          type: packet.type,
          seq: packet.seq,
          inputDebugId: packet.inputDebugId,
          error,
        });
      })
      .finally(() => {
        this.volatileInputInFlight.delete(coalesceKey);
        if (this.volatileInputPending.has(coalesceKey)) {
          void this.flushVolatileInput(coalesceKey);
        }
      });
  }

  private viewerHasControl(viewerSessionId: string): boolean {
    return viewerHasRemoteDesktopControl({
      ownerEmail: this.inputOwnerEmail,
      ownerViewerSessionId: this.liveOwnerViewerSessionId(),
      viewerEmail: this.viewerEmails.get(viewerSessionId) ?? null,
      viewerSessionId,
      liveViewerCount: this.inputTransports.size,
    });
  }

  private assignInputOwner(
    viewerSessionId: string,
    email?: unknown,
    options?: { keepReservedEmail?: boolean }
  ): void {
    this.rememberViewerEmail(viewerSessionId, email);
    this.inputOwnerViewerSessionId = viewerSessionId;
    const knownEmail = this.viewerEmails.get(viewerSessionId) ?? null;
    // Take control must replace the previous account. A remount before hello
    // should keep the reserved owner email so the other employee cannot steal
    // the mouse during the gap.
    this.inputOwnerEmail = knownEmail ?? (options?.keepReservedEmail ? this.inputOwnerEmail : null);
    console.info('[CloudflareRealtimePublisher] Input owner assigned', {
      ...this.inputControlSnapshot(viewerSessionId),
      keepReservedEmail: options?.keepReservedEmail === true,
      hasControl: this.viewerHasControl(viewerSessionId),
    });
    this.broadcastInputControlState();
  }

  private ensureInputOwner(viewerSessionId: string): void {
    if (!this.inputOwnerViewerSessionId) {
      this.assignInputOwner(viewerSessionId, undefined, { keepReservedEmail: true });
      return;
    }
    this.broadcastInputControlState();
  }

  private broadcastInputControlState(): void {
    const connectedEmails = uniqueRemoteDesktopViewerEmails([...this.viewerEmails.values()]);
    for (const [viewerSessionId, transport] of this.inputTransports) {
      if (transport.channel.readyState !== 'open') continue;
      const state: RemoteDesktopInputControlState = {
        type: 'inputControlState',
        protocolVersion: 2,
        connectedEmails,
        hasControl: this.viewerHasControl(viewerSessionId),
        ownerViewerSessionId: this.inputOwnerViewerSessionId,
        ...(this.inputOwnerEmail ? { ownerEmail: this.inputOwnerEmail } : {}),
      };
      transport.channel.send(JSON.stringify(state));
    }
  }

  private async attachViewerInputInternal(
    viewerSessionId: string,
    sourceDataChannelId?: number
  ): Promise<void> {
    this.pruneClosedViewerInputs();
    const existingTransport = this.inputTransports.get(viewerSessionId);
    if (existingTransport?.channel.readyState === 'open') {
      if (
        typeof sourceDataChannelId !== 'number' ||
        existingTransport.channel.id === sourceDataChannelId
      ) {
        return;
      }
      this.disposeViewerInput(viewerSessionId, existingTransport);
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
    await this.ensureControlPlane();
    const peer = this.peer;
    const sessionId = this.sessionId;
    if (!peer || !sessionId || this.closed) {
      throw new Error('Cloudflare Realtime visual publisher is not connected');
    }
    let transport: ViewerInputTransport | null = null;
    let createdChannel: RTCDataChannel | null = null;
    try {
      const response = await this.options.api.addDataChannels({
        sessionId,
        dataChannels: [
          {
            location: 'remote',
            sessionId: viewerSessionId,
            dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
            waitForAck: true,
            canReply: true,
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
      const duplicateTransport = [...this.inputTransports.values()].find(
        candidate => candidate.channel.id === negotiatedId
      );
      if (duplicateTransport) {
        throw new Error('Cloudflare Realtime reused an active publisher input channel id');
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
      createdChannel = channel;
      await renegotiateCloudflareDataChannelTransport(this.options.api, peer, sessionId);
      transport = {
        active: true,
        channel,
        dispatchTail: Promise.resolve(),
      };
      this.inputTransports.set(viewerSessionId, transport);
      this.ensureInputOwner(viewerSessionId);
    } catch (error) {
      createdChannel?.close();
      throw error;
    }
    if (!transport) {
      throw new Error('Cloudflare Realtime viewer input transport was not created');
    }
    const { channel } = transport;
    const acknowledgeChannel = (): void => {
      if (channel.readyState === 'open') {
        console.info('[CloudflareRealtimePublisher] Viewer input channel open', {
          ...this.inputControlSnapshot(viewerSessionId),
        });
        channel.send('ack');
        const ready: RemoteDesktopInputControlReady = {
          type: 'inputControlReady',
          protocolVersion: 2,
          heartbeatIntervalMs: 1_000,
          heartbeatTimeoutMs: 3_000,
        };
        channel.send(JSON.stringify(ready));
        this.ensureInputOwner(viewerSessionId);
      }
    };
    if (channel.readyState === 'open') {
      acknowledgeChannel();
    } else {
      channel.addEventListener('open', acknowledgeChannel, { once: true });
    }
    channel.addEventListener('message', event => {
      try {
        this.pruneClosedViewerInputs();
        const packet = JSON.parse(String(event.data)) as RemoteDesktopInputPacket;
        if (
          packet.type === 'inputControlHello' &&
          (packet as RemoteDesktopInputControlHello).protocolVersion >= 2
        ) {
          this.rememberViewerEmail(
            viewerSessionId,
            (packet as RemoteDesktopInputControlHello).email
          );
          const ready: RemoteDesktopInputControlReady = {
            type: 'inputControlReady',
            protocolVersion: 2,
            heartbeatIntervalMs: 1_000,
            heartbeatTimeoutMs: 3_000,
          };
          if (channel.readyState === 'open') {
            channel.send(JSON.stringify(ready));
          }
          const reclaim = viewerReclaimsRemoteDesktopControlOnHello({
            ownerEmail: this.inputOwnerEmail,
            ownerViewerSessionId: this.liveOwnerViewerSessionId(),
            viewerEmail: this.viewerEmails.get(viewerSessionId) ?? null,
            viewerSessionId,
          });
          console.info('[CloudflareRealtimePublisher] Viewer input hello', {
            ...this.inputControlSnapshot(viewerSessionId),
            reclaim,
            hasControl: this.viewerHasControl(viewerSessionId),
          });
          if (reclaim) {
            this.assignInputOwner(
              viewerSessionId,
              (packet as RemoteDesktopInputControlHello).email
            );
          } else {
            this.broadcastInputControlState();
          }
          return;
        }
        if (packet.type === 'takeControl') {
          console.info('[CloudflareRealtimePublisher] Take control', {
            ...this.inputControlSnapshot(viewerSessionId),
          });
          this.assignInputOwner(
            viewerSessionId,
            (packet as RemoteDesktopInputTakeControl).email ??
              this.viewerEmails.get(viewerSessionId)
          );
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
        if (!this.viewerHasControl(viewerSessionId)) {
          const now = Date.now();
          const lastLogAt = this.lastNotControllerLogAt.get(viewerSessionId) ?? 0;
          if (now - lastLogAt >= 2_000) {
            this.lastNotControllerLogAt.set(viewerSessionId, now);
            console.warn('[CloudflareRealtimePublisher] Dropping input from non-controller', {
              ...this.inputControlSnapshot(viewerSessionId),
              type: packet.type,
              seq: packet.seq,
              inputDebugId: packet.inputDebugId,
              hasControl: false,
            });
          }
          const ack: RemoteDesktopInputAck = {
            type: 'inputAck',
            status: 'not-controller',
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
        // Reliable keyboard/clicks must stay in DataChannel order. Volatile
        // move/scroll/mouseDrag used to share that same tail, so a slow
        // supervisor HTTP accept (250ms-3s in production logs) delayed typing.
        // Keep only the latest in-flight sample per viewer+type so a hover flood
        // cannot stall generation long enough to freeze the remote cursor.
        if (isVolatileRemoteDesktopInput(packet.type)) {
          const coalesceKey = getVolatileInputCoalesceKey(viewerSessionId, packet.type);
          this.volatileInputPending.set(coalesceKey, { packet, viewerSessionId });
          void this.flushVolatileInput(coalesceKey);
        } else {
          const relayInput = (): Promise<void> => {
            if (!transport.active) return Promise.resolve();
            const relayStartedAt = Date.now();
            return Promise.resolve(this.options.onInput(packet, viewerSessionId)).finally(() => {
              const relayMs = Date.now() - relayStartedAt;
              if (relayMs >= SLOW_INPUT_RELAY_LOG_MS) {
                console.warn('[CloudflareRealtimePublisher] Slow desktop input relay', {
                  viewerSessionId,
                  type: packet.type,
                  seq: packet.seq,
                  inputDebugId: packet.inputDebugId,
                  packetAgeMs,
                  relayMs,
                });
              }
            });
          };
          const dispatch = transport.dispatchTail.catch(() => undefined).then(relayInput);
          transport.dispatchTail = dispatch.catch(() => {
            // Keep the serialized tail fulfilled while handling the original rejection below.
          });
          void dispatch.catch(error => {
            console.warn('[CloudflareRealtimePublisher] Input dispatch failed', {
              viewerSessionId,
              type: packet.type,
              seq: packet.seq,
              inputDebugId: packet.inputDebugId,
              error,
            });
          });
        }
        // This acknowledgement is the transport acceptance boundary, not completion of a
        // potentially slow native HID side effect. Waiting for OS delivery here made healthy
        // fast-typing bursts exceed the viewer's liveness timer and reconnect mid-input.
        const ack: RemoteDesktopInputAck = {
          type: 'inputAck',
          status: 'accepted',
          hostReceivedAt,
          ...(typeof packet.inputDebugId === 'string' ? { inputDebugId: packet.inputDebugId } : {}),
          ...(typeof packet.seq === 'number' ? { seq: packet.seq } : {}),
        };
        if (channel.readyState === 'open') {
          channel.send(JSON.stringify(ack));
        }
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

  detachViewerInput(viewerSessionId: string): void {
    this.disposeViewerInput(viewerSessionId);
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
        this.clearReconnectTimer();
        this.options.onStateChange?.('connected');
      } else if (peer.connectionState === 'failed') {
        this.clearReconnectTimer();
        this.emitDisconnectDiagnostic('peer-connection-failed', { delayMs: 0, peer });
        this.scheduleReconnect(0, 'peer-connection-failed');
      } else if (peer.connectionState === 'disconnected') {
        this.emitDisconnectDiagnostic('peer-connection-disconnected', {
          delayMs: CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS,
          peer,
        });
        this.scheduleReconnect(
          CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS,
          'peer-connection-disconnected'
        );
      }
    });
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer != null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(delayMs: number, reason = 'reconnect-retry'): void {
    if (this.closed) {
      return;
    }
    if (reason === 'peer-connection-failed') {
      this.clearReconnectTimer();
    }
    if (this.reconnectTimer != null) {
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
    this.disposeControlPlane();
    this.peer?.close();
    this.peer = null;
  }

  private disposeControlPlane(): void {
    this.cursorChannel?.close();
    this.cursorChannel = null;
    for (const viewerSessionId of [...this.inputTransports.keys()]) {
      this.disposeViewerInput(viewerSessionId);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.volatileInputPending.clear();
    this.volatileInputInFlight.clear();
    if (this.reconnectTimer != null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const sessionId = this.sessionId;
    this.sessionId = null;
    this.disposePeer();
    if (sessionId) await this.options.api.closeSession?.(sessionId);
    this.options.onStateChange?.('closed');
  }
}
