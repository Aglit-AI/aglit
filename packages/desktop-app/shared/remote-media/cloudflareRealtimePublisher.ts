import { requireProviderMediaFanout, isProviderMediaFanoutEnabled } from './remote-media-transport-policy';
import * as publisherSupport from './cloudflareRealtimePublisherSupport';
export {
  waitForCloudflarePublisherMediaConnection,
  type CloudflareRealtimePublisherOptions,
} from './cloudflareRealtimePublisherSupport';
import {
  establishCloudflareDataChannelTransport,
  renegotiateCloudflareDataChannelTransport,
} from './cloudflareRealtimePeer';
import {
  CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED,
  INPUT_HEARTBEAT_TIMEOUT_MS,
  CLOUDFLARE_REMOTE_DESKTOP_CURSOR_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_VIEWER_INPUT_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_VIDEO_TRACK,
  type CloudflareRealtimeSource,
  type RemoteDesktopInputPacket,
  type RemoteDesktopInputAck,
  type RemoteDesktopInputHeartbeat,
  type RemoteDesktopInputHeartbeatReply,
  type RemoteDesktopInputControlHello,
  type RemoteDesktopInputControlState,
  type RemoteDesktopInputControlRevoked,
  type RemoteDesktopInputTakeControl,
} from './cloudflareRealtimeProtocol';
import { buildRemoteDesktopSendEncodings } from './remoteDesktopMediaProfile';
import { uniqueRemoteDesktopViewerEmails } from './remoteDesktopConnectedAccounts';
import {
  nextRemoteDesktopControlOwner,
  viewerHasRemoteDesktopControl,
  viewerReclaimsRemoteDesktopControlOnHello,
} from './remoteDesktopInputControl';
import { collectCloudflareRealtimePeerStats } from './cloudflareRealtimeDiagnostics';
import {
  CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS,
  shouldReconnectCloudflareRealtimeOnIceDisconnected,
} from './cloudflareRealtimeReconnectPolicy';

export class CloudflareRealtimePublisher {
  private readonly options: publisherSupport.CloudflareRealtimePublisherOptions;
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
  private volatileInputPending = new Map<string, publisherSupport.PendingVolatileInput>();
  private viewerEmails = new Map<string, string>();
  private inputOwnerViewerSessionId: string | null = null;
  private inputOwnerEmail: string | null = null;
  // Viewers booted by Take control. Their session stays revoked: a reconnect is a new session.
  private revokedViewerSessionIds = new Map<
    string,
    { takenByEmail: string | null; lastNoticeAt: number }
  >();
  private lastNotControllerLogAt = new Map<string, number>();
  private controlPlanePromise: Promise<void> | null = null;
  private connectPromise: Promise<CloudflareRealtimeSource> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private reconnectAttempt = 0;

  async collectMediaStats(): Promise<Record<string, string | number | boolean | null>> {
    const peer = this.peer;
    const sessionId = this.sessionId;
    const stats = await collectCloudflareRealtimePeerStats(peer);
    // A reconnect may replace the peer while getStats is pending.
    if (peer !== this.peer || sessionId !== this.sessionId || this.closed) return {};
    return publisherSupport.formatCloudflarePublisherMediaStats(
      peer,
      sessionId,
      this.mediaStream,
      stats
    );
  }

  private emitDisconnectDiagnostic(
    reason: string,
    options: { delayMs?: number; error?: unknown; peer?: RTCPeerConnection | null } = {}
  ): void {
    const peer = options.peer === undefined ? this.peer : options.peer;
    publisherSupport.emitCloudflarePublisherDisconnectDiagnostic(
      peer,
      this.mediaStream,
      this.options.correlationId,
      this.sessionId,
      this.reconnectAttempt,
      reason,
      options,
      diagnostic => this.options.onDisconnectDiagnostic?.(diagnostic)
    );
  }

  constructor(options: publisherSupport.CloudflareRealtimePublisherOptions) {
    this.options = options;
    this.createPeer = options.createPeer ?? (configuration => new RTCPeerConnection(configuration));
  }

  async connect(mediaStream: MediaStream): Promise<CloudflareRealtimeSource> {
    requireProviderMediaFanout();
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
    await publisherSupport.waitForCloudflarePublisherMediaConnection(peer);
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
        const claimedViewerSession = (packet as { viewerSessionId?: unknown }).viewerSessionId;
        const claimedViewerSessionId =
          boundViewerSessionId ??
          (typeof claimedViewerSession === 'string' ? claimedViewerSession.trim() : '');
        if (claimedViewerSessionId && this.revokedViewerSessionIds.has(claimedViewerSessionId)) {
          // A booted viewer must not reappear in the connected list or regain input.
          // Repeat the notice in case its first copy was lost while it was hidden.
          this.sendInputControlRevoked(claimedViewerSessionId);
          return;
        }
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
          publisherSupport.sendInputControlReady(channel);
          this.reclaimInputOwner(viewerSessionId, 'hello-reclaim');
          return;
        }
        if (packet.type === 'takeControl') {
          const takeover = packet as RemoteDesktopInputTakeControl;
          const bootedViewerSessionIds = this.controlHoldersExcept(viewerSessionId);
          this.assignInputOwner(
            viewerSessionId,
            takeover.email ?? this.viewerEmails.get(viewerSessionId),
            { reason: 'take-control', requestSentAt: takeover.sentAt }
          );
          for (const booted of bootedViewerSessionIds) {
            this.revokeViewerInput(booted, viewerSessionId);
          }
          return;
        }
        if (
          packet.type === 'inputPing' &&
          typeof (packet as RemoteDesktopInputHeartbeat).nonce === 'string' &&
          typeof (packet as RemoteDesktopInputHeartbeat).sentAt === 'number'
        ) {
          const heartbeat = packet as RemoteDesktopInputHeartbeat;
          if (!this.liveOwnerViewerSessionId()) {
            this.reclaimInputOwner(viewerSessionId, 'heartbeat-reclaim');
          }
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
        const packetAgeMs = publisherSupport.getPacketAgeMs(packet, hostReceivedAt);
        if (packetAgeMs !== null && packetAgeMs > publisherSupport.getPacketMaxAgeMs(packet)) {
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
          if (!this.inputOwnerViewerSessionId) {
            this.assignInputOwner(
              viewerSessionId,
              (packet as { email?: string }).email ?? this.viewerEmails.get(viewerSessionId),
              { reason: 'input-without-live-owner' }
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
        if (publisherSupport.isVolatileRemoteDesktopInput(packet.type)) {
          const coalesceKey = publisherSupport.getVolatileInputCoalesceKey(
            viewerSessionId,
            packet.type
          );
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
              publisherSupport.logInputDiagnostic('warn', 'Input dispatch failed', {
                viewerSessionId,
                type: packet.type,
                inputDebugId: packet.inputDebugId,
                error: error instanceof Error ? error.message : String(error),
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
    if (!normalized || this.closed || this.revokedViewerSessionIds.has(normalized)) return;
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
      timestamp: new Date().toISOString(),
      ownerLastSeenAt: this.viewerLastSeenAt.get(liveOwnerViewerSessionId ?? '') ?? null,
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
    const owner = this.inputOwnerViewerSessionId;
    if (
      owner &&
      Date.now() - (this.viewerLastSeenAt.get(owner) ?? 0) <= INPUT_HEARTBEAT_TIMEOUT_MS
    ) {
      return owner;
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
    publisherSupport.logInputDiagnostic('info', 'Viewer input detached', {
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
    // Hover/scroll bypass the reliable tail so pending native ACKs cannot delay the cursor.
    // Drag stays ordered with mouseDown; a refresh must not be needed to clear input lag.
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
      .then(() => {
        if (publisherSupport.shouldAckVolatileRemoteDesktopInput(packet.type)) {
          acknowledge('accepted');
        }
      })
      .catch(error => {
        acknowledge('failed');
        publisherSupport.logInputDiagnostic('warn', 'Input dispatch failed', {
          viewerSessionId,
          type: packet.type,
          seq: packet.seq,
          inputDebugId: packet.inputDebugId,
          error: error instanceof Error ? error.message : String(error),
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
      ownerViewerSessionId: this.inputOwnerViewerSessionId,
      viewerEmail: this.viewerEmails.get(viewerSessionId) ?? null,
      viewerSessionId,
      liveViewerCount: this.attachedViewers.size,
    });
  }

  private assignInputOwner(
    viewerSessionId: string,
    email?: unknown,
    options?: publisherSupport.InputOwnerAssignmentOptions
  ): void {
    const previousOwnerViewerSessionId = this.inputOwnerViewerSessionId;
    this.rememberViewerEmail(viewerSessionId, email);
    this.inputOwnerViewerSessionId = viewerSessionId;
    const knownEmail = this.viewerEmails.get(viewerSessionId) ?? null;
    // Take control must replace the previous account. A remount before hello
    // should keep the reserved owner email so the other employee cannot steal
    // the mouse during the gap.
    this.inputOwnerEmail = knownEmail ?? (options?.keepReservedEmail ? this.inputOwnerEmail : null);
    publisherSupport.logInputDiagnostic('info', 'Input owner assigned', {
      ...this.inputControlSnapshot(viewerSessionId),
      previousOwnerViewerSessionId,
      reason: options?.reason ?? 'initial-attachment',
      requestSentAt: options?.requestSentAt ?? null,
      keepReservedEmail: options?.keepReservedEmail === true,
      hasControl: this.viewerHasControl(viewerSessionId),
    });
    this.broadcastInputControlState();
  }

  private reclaimInputOwner(
    viewerSessionId: string,
    reason: 'hello-reclaim' | 'heartbeat-reclaim'
  ): void {
    const email = this.viewerEmails.get(viewerSessionId) ?? null;
    if (
      viewerReclaimsRemoteDesktopControlOnHello({
        ownerEmail: this.inputOwnerEmail,
        ownerViewerActive: Boolean(this.liveOwnerViewerSessionId()),
        ownerViewerSessionId: this.inputOwnerViewerSessionId,
        viewerEmail: email,
        viewerSessionId,
      })
    ) {
      this.assignInputOwner(viewerSessionId, email, { reason });
    } else {
      this.broadcastInputControlState();
    }
  }

  /**
   * The viewers that hold control right now, other than the requester: the owner session,
   * or, while the seat is reserved for an account after a remount, that account's viewers.
   */
  private controlHoldersExcept(requesterViewerSessionId: string): string[] {
    const owner = this.inputOwnerViewerSessionId;
    if (owner) return owner === requesterViewerSessionId ? [] : [owner];
    const ownerEmail = this.inputOwnerEmail?.toLowerCase();
    if (!ownerEmail) return [];
    return [...this.attachedViewers].filter(
      id =>
        id !== requesterViewerSessionId &&
        this.viewerEmails.get(id)?.toLowerCase() === ownerEmail
    );
  }

  /** Take control boots the previous holder: it is told to disconnect and loses its seat. */
  private revokeViewerInput(viewerSessionId: string, takenByViewerSessionId: string): void {
    this.revokedViewerSessionIds.set(viewerSessionId, {
      takenByEmail: this.viewerEmails.get(takenByViewerSessionId) ?? this.inputOwnerEmail,
      lastNoticeAt: 0,
    });
    while (this.revokedViewerSessionIds.size > 64) {
      const oldest = this.revokedViewerSessionIds.keys().next().value;
      if (oldest === undefined) break;
      this.revokedViewerSessionIds.delete(oldest);
    }
    publisherSupport.logInputDiagnostic('info', 'Viewer booted by take control', {
      ...this.inputControlSnapshot(takenByViewerSessionId),
      bootedViewerSessionId: viewerSessionId,
    });
    this.sendInputControlRevoked(viewerSessionId);
    this.disposeViewerInput(viewerSessionId);
  }

  private sendInputControlRevoked(viewerSessionId: string): void {
    const revoked = this.revokedViewerSessionIds.get(viewerSessionId);
    const channel = this.inputChannel;
    if (!revoked || !channel || channel.readyState !== 'open') return;
    const now = Date.now();
    if (now - revoked.lastNoticeAt < 1_000) return;
    revoked.lastNoticeAt = now;
    const notice: RemoteDesktopInputControlRevoked = {
      type: 'inputControlRevoked',
      protocolVersion: 2,
      viewerSessionId,
      sentAt: now,
      ...(revoked.takenByEmail ? { takenByEmail: revoked.takenByEmail } : {}),
    };
    try {
      channel.send(JSON.stringify(notice));
    } catch {
      // The next packet from the booted viewer repeats the notice.
    }
  }

  private ensureInputOwner(viewerSessionId: string): void {
    if (!this.inputOwnerViewerSessionId) {
      this.assignInputOwner(viewerSessionId, undefined, { keepReservedEmail: true });
      return;
    }
    this.broadcastInputControlState();
  }

  private announceSharedInputChannel(): void {
    const channel = this.inputChannel;
    if (!channel || channel.readyState !== 'open') return;
    channel.send('ack');
    publisherSupport.sendInputControlReady(channel);
    this.broadcastInputControlState();
  }

  private broadcastInputControlState(): void {
    const channel = this.inputChannel;
    if (!channel || channel.readyState !== 'open') return;
    const connectedEmails = uniqueRemoteDesktopViewerEmails([...this.viewerEmails.values()]);
    const state: RemoteDesktopInputControlState = {
      type: 'inputControlState',
      protocolVersion: 2,
      connectedEmails,
      connectedViewerCount: this.attachedViewers.size,
      hasControl: Boolean(this.inputOwnerViewerSessionId || this.inputOwnerEmail),
      ownerViewerSessionId: this.inputOwnerViewerSessionId,
      ...(this.inputOwnerEmail ? { ownerEmail: this.inputOwnerEmail } : {}),
    };
    channel.send(JSON.stringify(state));
  }

  listLiveViewerInputs(): string[] {
    return publisherSupport.listLiveViewerInputs(this.viewerLastSeenAt, id =>
      this.hasViewerInput(id)
    );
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

  pruneViewerInputs(_activeViewerSessionIds: ReadonlySet<string>): string[] {
    return publisherSupport.pruneViewerInputs(this.viewerLastSeenAt, viewerSessionId =>
      this.disposeViewerInput(viewerSessionId)
    );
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
    if (!isProviderMediaFanoutEnabled()) return;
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
          delayMs: publisherSupport.RECONNECT_DELAY_MS,
          error,
        });
        this.scheduleReconnect(publisherSupport.RECONNECT_DELAY_MS, 'reconnect-retry');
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
    if (this.reconnectTimer != null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const sessionId = this.sessionId;
    this.sessionId = null;
    this.disposePeer();
    try {
      if (sessionId) await this.options.api.closeSession?.(sessionId);
    } finally {
      // Local media is already disposed, even when remote cleanup fails.
      this.options.onStateChange?.('closed');
    }
  }
}
