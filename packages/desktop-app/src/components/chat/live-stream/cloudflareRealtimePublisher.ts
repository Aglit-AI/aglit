import {
  establishCloudflareDataChannelTransport,
  renegotiateCloudflareDataChannelTransport,
} from './cloudflareRealtimePeer';
import {
  CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED,
  CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_VIEWER_INPUT_CHANNEL,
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
import { buildRemoteDesktopSendEncodings } from './remoteDesktopMediaProfile';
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
import {
  CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS,
  getRemoteDesktopInputMaxAgeMs,
  shouldReconnectCloudflareRealtimeOnIceDisconnected,
} from './cloudflareRealtimeReconnectPolicy';

const RECONNECT_DELAY_MS = 1_500;
// Keep inactive viewer leases long enough for a backgrounded browser tab to thaw and
// reconnect without turning one authenticated account into a competing controller.
const SHARED_INPUT_VIEWER_GRACE_MS = 10 * 60_000;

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
  getRemoteDesktopInputMaxAgeMs(packet.type);

const getVolatileInputCoalesceKey = (
  viewerSessionId: string,
  type: RemoteDesktopInputPacket['type']
): string => `${viewerSessionId}\0${type}`;

export type CloudflareRealtimePublisherOptions = {
  api: CloudflareRealtimeSessionApi;
  correlationId: string;
  createPeer?: (configuration: RTCConfiguration) => RTCPeerConnection;
  onInput: (packet: RemoteDesktopInputPacket, viewerSessionId: string) => Promise<void>;
  onDisconnectDiagnostic?: (diagnostic: CloudflareRealtimeDisconnectDiagnostic) => void;
  onPublished?: (source: CloudflareRealtimeSource) => Promise<void> | void;
  onStateChange?: (state: CloudflareRealtimeState) => void;
};

const PUBLISHER_MEDIA_CONNECT_TIMEOUT_MS = 15_000;
const PUBLISHER_LEASE_HEARTBEAT_INTERVAL_MS = 15_000;
const PUBLISHER_LEASE_FAILURE_THRESHOLD = 2;

export const waitForCloudflarePublisherMediaConnection = async (
  peer: RTCPeerConnection,
  timeoutMs = PUBLISHER_MEDIA_CONNECT_TIMEOUT_MS
): Promise<void> => {
  // Every browser RTCPeerConnection implements getStats. Lightweight unit fakes that only verify
  // SDP construction do not; they cannot model asynchronous ICE connectivity and may skip this gate.
  if (typeof peer.getStats !== 'function') return;
  if (peer.connectionState === 'connected') return;
  await new Promise<void>((resolve, reject) => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (timeoutId != null) globalThis.clearTimeout(timeoutId);
      peer.removeEventListener?.('connectionstatechange', onConnectionStateChange);
    };
    const settle = (error?: Error) => {
      cleanup();
      error ? reject(error) : resolve();
    };
    const onConnectionStateChange = () => {
      if (peer.connectionState === 'connected') {
        settle();
      } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
        settle(new Error(`Cloudflare publisher media peer ${peer.connectionState} before ready`));
      }
    };
    peer.addEventListener('connectionstatechange', onConnectionStateChange);
    timeoutId = globalThis.setTimeout(
      () => settle(new Error('Cloudflare publisher media peer did not connect before timeout')),
      timeoutMs
    );
    onConnectionStateChange();
  });
};

export class CloudflareRealtimePublisher {
  private readonly options: CloudflareRealtimePublisherOptions;
  private readonly createPeer: (configuration: RTCConfiguration) => RTCPeerConnection;
  private peer: RTCPeerConnection | null = null;
  private mediaStream: MediaStream | null = null;
  private sessionId: string | null = null;
  private cursorChannel: RTCDataChannel | null = null;
  private inputChannel: RTCDataChannel | null = null;
  private viewerInputChannels = new Map<string, RTCDataChannel>();
  private viewerInputAttachments = new Map<string, Promise<void>>();
  private viewerInputAttachTail: Promise<void> = Promise.resolve();
  private inputDispatchTail: Promise<void> = Promise.resolve();
  private attachedViewers = new Set<string>();
  private viewerLastSeenAt = new Map<string, number>();
  private volatileInputInFlight = new Set<string>();
  private volatileInputPending = new Map<string, PendingVolatileInput>();
  private viewerEmails = new Map<string, string>();
  private inputOwnerViewerSessionId: string | null = null;
  private inputOwnerEmail: string | null = null;
  private lastNotControllerLogAt = new Map<string, number>();
  private controlPlanePromise: Promise<void> | null = null;
  private connectPromise: Promise<CloudflareRealtimeSource> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private reconnectAttempt = 0;
  private publisherLeaseTimer: ReturnType<typeof setTimeout> | null = null;
  private publisherLeaseInFlight: Promise<void> | null = null;
  private publisherLeaseFailures = 0;

  async collectMediaStats(): Promise<Record<string, string | number | boolean | null>> {
    const peer = this.peer;
    const sessionId = this.sessionId;
    const stats = await collectCloudflareRealtimePeerStats(peer);
    // A reconnect may replace the peer while getStats is pending.
    if (peer !== this.peer || sessionId !== this.sessionId || this.closed) return {};
    const tracks = this.mediaStream?.getVideoTracks() ?? [];
    const track = tracks[0];
    const settings = track?.getSettings();
    const videoSenders = peer?.getSenders().filter(sender => sender.track?.kind === 'video') ?? [];
    const senderStats: Record<string, string | number | boolean | null> = {};
    videoSenders.forEach((sender, senderIndex) => {
      const parameters = sender.getParameters();
      const prefix = `videoSender.${senderIndex}`;
      senderStats[`${prefix}.encodingCount`] = parameters.encodings.length;
      senderStats[`${prefix}.degradationPreference`] = parameters.degradationPreference ?? null;
      parameters.encodings.forEach((encoding, encodingIndex) => {
        const encodingPrefix = `${prefix}.encoding.${encodingIndex}`;
        senderStats[`${encodingPrefix}.active`] = encoding.active ?? true;
        senderStats[`${encodingPrefix}.rid`] = encoding.rid ?? null;
        senderStats[`${encodingPrefix}.maxBitrate`] = encoding.maxBitrate ?? null;
        senderStats[`${encodingPrefix}.maxFramerate`] = encoding.maxFramerate ?? null;
        senderStats[`${encodingPrefix}.scaleResolutionDownBy`] =
          encoding.scaleResolutionDownBy ?? null;
      });
    });
    return {
      ...stats,
      ...senderStats,
      publisherSessionId: sessionId,
      publisherPeerCount: peer ? 1 : 0,
      videoSenderCount: videoSenders.length,
      captureVideoTrackCount: tracks.length,
      captureWidth: settings?.width ?? null,
      captureHeight: settings?.height ?? null,
      captureFrameRate: settings?.frameRate ?? null,
      captureReadyState: track?.readyState ?? null,
      captureMuted: track?.muted ?? null,
      captureContentHint: track?.contentHint ?? null,
    };
  }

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
    try {
      return await this.connectAttempt(reconnecting);
    } catch (error) {
      const failedSessionId = this.sessionId;
      this.sessionId = null;
      this.clearPublisherLeaseTimer();
      this.disposePeer();
      if (failedSessionId) {
        await this.options.api.closeSession?.(failedSessionId).catch(() => undefined);
      }
      throw error;
    }
  }

  private async connectAttempt(reconnecting: boolean): Promise<CloudflareRealtimeSource> {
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
      inputChannelMode: 'per-viewer',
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
      sendEncodings: buildRemoteDesktopSendEncodings(),
      streams: [mediaStream],
    });
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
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
    await waitForCloudflarePublisherMediaConnection(peer);
    await this.renewPublisherLease(peer, session.sessionId);
    const source = {
      publisherSessionId: session.sessionId,
      videoTrackName: CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK,
    };
    await this.options.onPublished?.(source);
    this.reconnectAttempt = 0;
    this.options.onStateChange?.('connected');
    this.startPublisherLeaseTimer(peer, session.sessionId);
    // Cursor, viewer input, and video now share this one durable peer/session.
    return source;
  }

  private async renewPublisherLease(peer: RTCPeerConnection, sessionId: string): Promise<void> {
    if (peer !== this.peer || sessionId !== this.sessionId || this.closed) {
      throw new Error('Cloudflare publisher changed before its source lease could be renewed');
    }
    if (!this.options.api.heartbeatPublisher) return;
    await this.options.api.heartbeatPublisher(sessionId, CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK);
    this.publisherLeaseFailures = 0;
  }

  private queuePublisherLeaseRenewal(peer: RTCPeerConnection, sessionId: string): void {
    if (this.closed || peer !== this.peer || sessionId !== this.sessionId) return;
    if (this.publisherLeaseInFlight) return;
    this.publisherLeaseInFlight = this.renewPublisherLease(peer, sessionId)
      .then(() => this.startPublisherLeaseTimer(peer, sessionId))
      .catch(error => this.handlePublisherLeaseFailure(peer, sessionId, error))
      .finally(() => {
        this.publisherLeaseInFlight = null;
      });
  }

  private ensurePublisherLeaseTimer(peer: RTCPeerConnection, sessionId: string): void {
    if (this.publisherLeaseTimer != null || this.publisherLeaseInFlight) return;
    this.startPublisherLeaseTimer(peer, sessionId);
  }

  private startPublisherLeaseTimer(peer: RTCPeerConnection, sessionId: string): void {
    this.clearPublisherLeaseTimer();
    if (!this.options.api.heartbeatPublisher || this.closed) return;
    this.publisherLeaseTimer = globalThis.setTimeout(() => {
      this.publisherLeaseTimer = null;
      this.queuePublisherLeaseRenewal(peer, sessionId);
    }, PUBLISHER_LEASE_HEARTBEAT_INTERVAL_MS);
  }

  private handlePublisherLeaseFailure(
    peer: RTCPeerConnection,
    sessionId: string,
    error: unknown
  ): void {
    if (peer !== this.peer || sessionId !== this.sessionId || this.closed) return;
    this.publisherLeaseFailures += 1;
    this.emitDisconnectDiagnostic('publisher-lease-renewal-failed', { error, peer });
    if (this.publisherLeaseFailures >= PUBLISHER_LEASE_FAILURE_THRESHOLD) {
      this.scheduleReconnect(0, 'publisher-lease-failed');
      return;
    }
    this.startPublisherLeaseTimer(peer, sessionId);
  }

  private clearPublisherLeaseTimer(): void {
    if (this.publisherLeaseTimer != null) {
      globalThis.clearTimeout(this.publisherLeaseTimer);
      this.publisherLeaseTimer = null;
    }
  }

  private ensureControlPlane(): Promise<void> {
    if (this.controlPlanePromise) return this.controlPlanePromise;
    if (this.cursorChannel && this.inputChannel) return Promise.resolve();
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
      const channelResponse = await this.options.api.addDataChannels({
        sessionId,
        dataChannels: [
          { location: 'local', dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL },
          { location: 'local', dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL },
        ],
      });
      if (peer !== this.peer || sessionId !== this.sessionId || this.closed) return;
      const cursor = channelResponse.dataChannels.find(
        channel => channel.dataChannelName === CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL
      );
      const input = channelResponse.dataChannels.find(
        channel => channel.dataChannelName === CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL
      );
      if (!cursor || !input) {
        throw new Error('Cloudflare Realtime did not create the desktop control DataChannels');
      }
      this.cursorChannel = peer.createDataChannel(CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL, {
        negotiated: true,
        id: cursor.id,
        ordered: false,
        maxRetransmits: 0,
      });
      const inputChannel = peer.createDataChannel(CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL, {
        negotiated: true,
        id: input.id,
        ordered: true,
      });
      this.inputChannel = inputChannel;
      this.bindSharedInputChannel(inputChannel);
      await renegotiateCloudflareDataChannelTransport(this.options.api, peer, sessionId);
    } catch (error) {
      this.cursorChannel?.close();
      this.cursorChannel = null;
      this.inputChannel?.close();
      this.inputChannel = null;
      throw error;
    }
  }

  private bindSharedInputChannel(
    sourceChannel: RTCDataChannel,
    boundViewerSessionId?: string
  ): void {
    const isCurrentChannel = () =>
      boundViewerSessionId
        ? this.viewerInputChannels.get(boundViewerSessionId) === sourceChannel
        : this.inputChannel === sourceChannel;
    const resolveViewerSessionId = (packet: {
      email?: string;
      viewerSessionId?: string;
    }): string => {
      // A dedicated channel's authenticated source fixes its viewer identity.
      // A packet cannot select a different viewer by claiming another session ID.
      if (boundViewerSessionId) return boundViewerSessionId;
      if (typeof packet.viewerSessionId === 'string' && packet.viewerSessionId.trim()) {
        const viewerSessionId = packet.viewerSessionId.trim();
        this.rememberAttachedViewer(viewerSessionId);
        return viewerSessionId;
      }
      const email = typeof packet.email === 'string' ? packet.email.trim().toLowerCase() : '';
      if (email) {
        for (const [viewerSessionId, stored] of this.viewerEmails) {
          if (stored === email) return viewerSessionId;
        }
      }
      if (this.attachedViewers.size === 1) return [...this.attachedViewers][0]!;
      return this.inputOwnerViewerSessionId ?? [...this.attachedViewers][0] ?? 'shared-input';
    };
    const handleOpen = () => {
      if (!isCurrentChannel() || sourceChannel.readyState !== 'open') return;
      this.announceSharedInputChannel();
    };
    if (sourceChannel.readyState === 'open') handleOpen();
    else sourceChannel.addEventListener('open', handleOpen, { once: true });
    if (boundViewerSessionId) {
      sourceChannel.addEventListener(
        'close',
        () => {
          if (!isCurrentChannel()) return;
          this.disposeViewerInput(boundViewerSessionId);
        },
        { once: true }
      );
    }
    sourceChannel.addEventListener('message', event => {
      if (!isCurrentChannel()) return;
      const channel = this.inputChannel;
      if (!channel) return;
      try {
        const raw = String(event.data);
        if (raw === 'ack') {
          this.broadcastInputControlState();
          return;
        }
        const packet = JSON.parse(raw) as RemoteDesktopInputPacket;
        const viewerSessionId = resolveViewerSessionId(
          packet as { email?: string; viewerSessionId?: string }
        );
        this.rememberAttachedViewer(viewerSessionId);
        if (
          packet.type === 'inputControlHello' &&
          (packet as RemoteDesktopInputControlHello).protocolVersion >= 2
        ) {
          this.rememberViewerEmail(
            viewerSessionId,
            (packet as RemoteDesktopInputControlHello).email
          );
          this.sendInputControlReady(channel);
          const reclaim = viewerReclaimsRemoteDesktopControlOnHello({
            connectedEmails: [...this.viewerEmails.values()],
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
          if (channel.readyState === 'open') channel.send(JSON.stringify(reply));
          return;
        }
        const hostReceivedAt = Date.now();
        const packetAgeMs = getPacketAgeMs(packet, hostReceivedAt);
        if (packetAgeMs !== null && packetAgeMs > getPacketMaxAgeMs(packet)) {
          const ack: RemoteDesktopInputAck = {
            type: 'inputAck',
            status: 'dropped-stale',
            hostReceivedAt,
            ...(typeof packet.inputDebugId === 'string'
              ? { inputDebugId: packet.inputDebugId }
              : {}),
            ...(typeof packet.seq === 'number' ? { seq: packet.seq } : {}),
          };
          if (channel.readyState === 'open') channel.send(JSON.stringify(ack));
          return;
        }
        if (!this.viewerHasControl(viewerSessionId)) {
          if (!this.liveOwnerViewerSessionId()) {
            this.assignInputOwner(
              viewerSessionId,
              (packet as { email?: string }).email ?? this.viewerEmails.get(viewerSessionId)
            );
          } else {
            const ack: RemoteDesktopInputAck = {
              type: 'inputAck',
              status: 'not-controller',
              hostReceivedAt,
              ...(typeof packet.inputDebugId === 'string'
                ? { inputDebugId: packet.inputDebugId }
                : {}),
              ...(typeof packet.seq === 'number' ? { seq: packet.seq } : {}),
            };
            if (channel.readyState === 'open') channel.send(JSON.stringify(ack));
            return;
          }
        }
        if (isVolatileRemoteDesktopInput(packet.type)) {
          const coalesceKey = getVolatileInputCoalesceKey(viewerSessionId, packet.type);
          const previous = this.volatileInputPending.get(coalesceKey)?.packet;
          // Pointer positions replace older positions; wheel deltas are distances.
          // Preserve pending distance instead of dropping scroll events under load.
          if (
            packet.type === 'scroll' &&
            previous?.type === 'scroll' &&
            previous.coordinateSystem === packet.coordinateSystem
          ) {
            for (const axis of ['deltaX', 'deltaY'] as const) {
              const before = previous[axis];
              const next = packet[axis];
              packet[axis] =
                (typeof before === 'number' && Number.isFinite(before) ? before : 0) +
                (typeof next === 'number' && Number.isFinite(next) ? next : 0);
            }
          }
          this.volatileInputPending.set(coalesceKey, { packet, viewerSessionId });
          void this.flushVolatileInput(coalesceKey);
        } else {
          // Receipt and completion are separate facts. Receipt stops the viewer from
          // replaying a packet over HTTP while native dispatch is still in progress;
          // the final ACK still reports whether the OS helper accepted the action.
          const receivedAck: RemoteDesktopInputAck = {
            type: 'inputAck',
            status: 'received',
            hostReceivedAt,
            ...(typeof packet.inputDebugId === 'string'
              ? { inputDebugId: packet.inputDebugId }
              : {}),
            ...(typeof packet.seq === 'number' ? { seq: packet.seq } : {}),
          };
          if (channel.readyState === 'open') channel.send(JSON.stringify(receivedAck));
          const relayInput = (): Promise<void> =>
            Promise.resolve(this.options.onInput(packet, viewerSessionId));
          const dispatch = this.inputDispatchTail.catch(() => undefined).then(relayInput);
          this.inputDispatchTail = dispatch.catch(() => undefined);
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
              if (channel.readyState === 'open') channel.send(JSON.stringify(ack));
            },
            error => {
              console.warn('[CloudflareRealtimePublisher] Input dispatch failed', {
                viewerSessionId,
                type: packet.type,
                inputDebugId: packet.inputDebugId,
                error,
              });
              const ack: RemoteDesktopInputAck = {
                type: 'inputAck',
                status: 'failed',
                hostReceivedAt,
                ...(typeof packet.inputDebugId === 'string'
                  ? { inputDebugId: packet.inputDebugId }
                  : {}),
                ...(typeof packet.seq === 'number' ? { seq: packet.seq } : {}),
              };
              if (channel.readyState === 'open') channel.send(JSON.stringify(ack));
            }
          );
        }
      } catch (error) {
        console.warn('[CloudflareRealtimePublisher] Invalid input packet', error);
      }
    });
  }

  async attachViewerInput(viewerSessionId: string, _sourceDataChannelId?: number): Promise<void> {
    await this.ensureControlPlane();
    const normalized = viewerSessionId.trim();
    if (!normalized || this.closed) return;
    const existingChannel = this.viewerInputChannels.get(normalized);
    if (
      existingChannel &&
      existingChannel.readyState !== 'closing' &&
      existingChannel.readyState !== 'closed'
    )
      return;
    if (existingChannel) this.disposeViewerInput(normalized);
    const pending = this.viewerInputAttachments.get(normalized);
    if (pending) return pending;
    const peer = this.peer;
    const sessionId = this.sessionId;
    if (!peer || !sessionId) return;
    const attach = this.viewerInputAttachTail
      .catch(() => undefined)
      .then(async () => {
        if (
          this.closed ||
          peer !== this.peer ||
          sessionId !== this.sessionId ||
          this.viewerInputAttachments.get(normalized) !== attach
        )
          return;
        const response = await this.options.api.addDataChannels({
          sessionId,
          dataChannels: [
            {
              location: 'remote',
              sessionId: normalized,
              dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_VIEWER_INPUT_CHANNEL,
              canReply: false,
            },
          ],
        });
        if (
          this.closed ||
          peer !== this.peer ||
          sessionId !== this.sessionId ||
          this.viewerInputAttachments.get(normalized) !== attach
        )
          return;
        const descriptor = response.dataChannels.find(
          channel => channel.dataChannelName === CLOUDFLARE_REMOTE_DESKTOP_VIEWER_INPUT_CHANNEL
        );
        if (!descriptor) throw new Error('Cloudflare did not attach the viewer input publication');
        const channel = peer.createDataChannel(
          `${CLOUDFLARE_REMOTE_DESKTOP_VIEWER_INPUT_CHANNEL}:${normalized}`,
          {
            negotiated: true,
            id: descriptor.id,
            ordered: true,
          }
        );
        this.viewerInputChannels.set(normalized, channel);
        this.bindSharedInputChannel(channel, normalized);
        this.rememberAttachedViewer(normalized);
        if (this.attachedViewers.size === 1 && !this.inputOwnerViewerSessionId) {
          this.ensureInputOwner(normalized);
        }
        this.announceSharedInputChannel();
      })
      .finally(() => {
        if (this.viewerInputAttachments.get(normalized) === attach) {
          this.viewerInputAttachments.delete(normalized);
        }
      });
    this.viewerInputAttachments.set(normalized, attach);
    this.viewerInputAttachTail = attach.catch(() => undefined);
    return attach;
  }

  private rememberAttachedViewer(viewerSessionId: string): void {
    if (!viewerSessionId) return;
    this.attachedViewers.add(viewerSessionId);
    this.viewerLastSeenAt.set(viewerSessionId, Date.now());
  }

  listAttachedViewerInputs(): string[] {
    return [...this.attachedViewers];
  }

  private inputControlSnapshot(viewerSessionId?: string): Record<string, unknown> {
    const liveOwnerViewerSessionId =
      this.inputOwnerViewerSessionId && this.attachedViewers.has(this.inputOwnerViewerSessionId)
        ? this.inputOwnerViewerSessionId
        : null;
    return {
      correlationId: this.options.correlationId,
      sessionId: this.sessionId,
      liveViewers: this.attachedViewers.size,
      ownerEmail: this.inputOwnerEmail,
      ownerViewerSessionId: this.inputOwnerViewerSessionId,
      liveOwnerViewerSessionId,
      connectedEmails: uniqueRemoteDesktopViewerEmails([...this.viewerEmails.values()]),
      ...(viewerSessionId
        ? {
            viewerSessionId,
            viewerEmail: this.viewerEmails.get(viewerSessionId) ?? null,
            channelState: this.inputChannel?.readyState ?? null,
          }
        : {}),
    };
  }

  private liveOwnerViewerSessionId(): string | null {
    if (
      this.inputOwnerViewerSessionId &&
      this.attachedViewers.has(this.inputOwnerViewerSessionId)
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

  private disposeViewerInput(viewerSessionId: string): void {
    this.viewerInputAttachments.delete(viewerSessionId);
    const channel = this.viewerInputChannels.get(viewerSessionId);
    this.viewerInputChannels.delete(viewerSessionId);
    channel?.close();
    if (!this.attachedViewers.has(viewerSessionId)) {
      return;
    }
    const wasOwner = this.inputOwnerViewerSessionId === viewerSessionId;
    this.attachedViewers.delete(viewerSessionId);
    this.viewerLastSeenAt.delete(viewerSessionId);
    this.viewerEmails.delete(viewerSessionId);
    this.clearVolatileInputCoalesce(viewerSessionId);
    this.lastNotControllerLogAt.delete(viewerSessionId);
    if (wasOwner) {
      const nextOwner = nextRemoteDesktopControlOwner({
        previousOwnerEmail: this.inputOwnerEmail,
        previousOwnerViewerSessionId: viewerSessionId,
        remainingViewerSessionIds: [...this.attachedViewers],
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
    const acknowledge = (status: RemoteDesktopInputAck['status']): void => {
      const channel = this.inputChannel;
      if (!channel || channel.readyState !== 'open') return;
      channel.send(
        JSON.stringify({
          type: 'inputAck',
          status,
          hostReceivedAt: Date.now(),
          ...(typeof packet.inputDebugId === 'string' ? { inputDebugId: packet.inputDebugId } : {}),
          ...(typeof packet.seq === 'number' ? { seq: packet.seq } : {}),
        } satisfies RemoteDesktopInputAck)
      );
    };
    // Hover/scroll must not wait for click/key native ACKs. Putting them on the shared
    // inputDispatchTail made the remote cursor trail more the longer the session ran;
    // a viewer refresh emptied the tail and felt snappy again. mouseDrag stays on the
    // reliable tail so it cannot overtake mouseDown.
    const relayInput = (): Promise<void> =>
      Promise.resolve(this.options.onInput(packet, viewerSessionId));
    const shouldJoinReliableTail = packet.type === 'mouseDrag';
    const dispatch = shouldJoinReliableTail
      ? this.inputDispatchTail.catch(() => undefined).then(relayInput)
      : relayInput();
    if (shouldJoinReliableTail) {
      this.inputDispatchTail = dispatch.catch(() => undefined);
    }
    return dispatch
      .then(() => acknowledge('accepted'))
      .catch(error => {
        acknowledge('failed');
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
      liveViewerCount: this.attachedViewers.size,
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

  private sendInputControlReady(channel: RTCDataChannel): void {
    if (channel.readyState !== 'open') return;
    channel.send(
      JSON.stringify({
        type: 'inputControlReady',
        protocolVersion: 2,
        heartbeatIntervalMs: 1_000,
        heartbeatTimeoutMs: 3_000,
      } satisfies RemoteDesktopInputControlReady)
    );
  }

  private announceSharedInputChannel(): void {
    const channel = this.inputChannel;
    if (!channel || channel.readyState !== 'open') return;
    channel.send('ack');
    this.sendInputControlReady(channel);
    this.broadcastInputControlState();
  }

  private broadcastInputControlState(): void {
    const channel = this.inputChannel;
    if (!channel || channel.readyState !== 'open') return;
    const connectedEmails = uniqueRemoteDesktopViewerEmails([...this.viewerEmails.values()]);
    const liveOwnerViewerSessionId = this.liveOwnerViewerSessionId();
    const state: RemoteDesktopInputControlState = {
      type: 'inputControlState',
      protocolVersion: 2,
      connectedEmails,
      connectedViewerCount: this.attachedViewers.size,
      hasControl: Boolean(liveOwnerViewerSessionId || this.inputOwnerEmail),
      ownerViewerSessionId: liveOwnerViewerSessionId,
      ...(this.inputOwnerEmail ? { ownerEmail: this.inputOwnerEmail } : {}),
    };
    channel.send(JSON.stringify(state));
  }

  hasViewerInput(viewerSessionId: string): boolean {
    const channel = this.viewerInputChannels.get(viewerSessionId);
    return (
      this.inputChannel?.readyState === 'open' &&
      (channel ? channel.readyState === 'open' : this.attachedViewers.has(viewerSessionId))
    );
  }

  detachViewerInput(viewerSessionId: string): void {
    this.disposeViewerInput(viewerSessionId);
  }

  pruneViewerInputs(activeViewerSessionIds: ReadonlySet<string>): void {
    const now = Date.now();
    for (const viewerSessionId of [...this.attachedViewers]) {
      if (activeViewerSessionIds.has(viewerSessionId)) continue;
      const lastSeenAt = this.viewerLastSeenAt.get(viewerSessionId) ?? 0;
      if (now - lastSeenAt < SHARED_INPUT_VIEWER_GRACE_MS) continue;
      this.disposeViewerInput(viewerSessionId);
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
        if (this.sessionId) {
          // ICE flaps can emit `connected` repeatedly. Restart the periodic timer if it was
          // cleared, but do not fire a lease renewal on every transition — that floods the
          // public API and device tunnel with overlapping 15-30s heartbeat requests.
          this.ensurePublisherLeaseTimer(peer, this.sessionId);
        }
      } else if (peer.connectionState === 'failed') {
        this.clearPublisherLeaseTimer();
        this.clearReconnectTimer();
        this.emitDisconnectDiagnostic('peer-connection-failed', { delayMs: 0, peer });
        this.scheduleReconnect(0, 'peer-connection-failed');
      } else if (peer.connectionState === 'disconnected') {
        this.clearPublisherLeaseTimer();
        this.emitDisconnectDiagnostic('peer-connection-disconnected', { peer });
        if (
          shouldReconnectCloudflareRealtimeOnIceDisconnected(
            CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS
          )
        ) {
          this.scheduleReconnect(CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS, 'reconnect-retry');
        }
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
    this.reconnectTimer = globalThis.setTimeout(() => {
      this.reconnectTimer = null;
      if (reason === 'reconnect-retry') {
        this.emitDisconnectDiagnostic(reason, { delayMs });
      }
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
    this.viewerInputAttachments.clear();
    this.viewerInputAttachTail = Promise.resolve();
    this.cursorChannel?.close();
    this.cursorChannel = null;
    this.inputChannel?.close();
    this.inputChannel = null;
    this.inputDispatchTail = Promise.resolve();
    for (const viewerSessionId of [...this.attachedViewers]) {
      this.disposeViewerInput(viewerSessionId);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.volatileInputPending.clear();
    this.volatileInputInFlight.clear();
    this.clearPublisherLeaseTimer();
    if (this.reconnectTimer != null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const sessionId = this.sessionId;
    this.sessionId = null;
    this.disposePeer();
    if (sessionId) await this.options.api.closeSession?.(sessionId);
    this.options.onStateChange?.('closed');
  }
}
