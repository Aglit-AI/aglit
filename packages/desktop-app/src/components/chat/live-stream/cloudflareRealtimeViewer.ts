import {
  applyCloudflareRemoteOffer,
  establishCloudflareDataChannelTransport,
  renegotiateCloudflareDataChannelTransport,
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
  type RemoteDesktopInputControlState,
  type RemoteDesktopInputTakeControl,
} from './cloudflareRealtimeProtocol';
import {
  collectCloudflareRealtimePeerStats,
  createCloudflareRealtimeDisconnectDiagnostic,
} from './cloudflareRealtimeDiagnostics';
import {
  CLOUDFLARE_ICE_DISCONNECTED_RECONNECT_GRACE_MS,
  pruneTimedOutReliableInputAcks,
  shouldDisposeCloudflareRealtimeInputOnControlFailure,
  shouldReconnectCloudflareRealtimeOnIceDisconnected,
  shouldReplaceCloudflareRealtimeMediaSession,
} from './cloudflareRealtimeReconnectPolicy';
import {
  viewerHasRemoteDesktopControl,
  viewerReclaimsRemoteDesktopControlOnHello,
} from './remoteDesktopInputControl';

const RECONNECT_DELAY_MS = 1_500;
const RECONNECT_MAX_DELAY_MS = 15_000;
const SOURCE_RETRY_DELAYS_MS = [0, 150, 350, 700, 1_400, 2_800, 5_000, 8_000] as const;
const MISSING_TRACK_RETRY_DELAYS_MS = [250, 750, 1_500, 3_000, 6_000, 10_000] as const;
const INPUT_HEARTBEAT_INTERVAL_MS = 1_000;
const INPUT_HEARTBEAT_TIMEOUT_MS = 3_000;
const RELIABLE_INPUT_ACK_TIMEOUT_MS = 750;
const INPUT_CONTROL_HELLO_RETRY_MS = 1_000;
const TAKE_CONTROL_RETRY_MS = 750;
const INPUT_CHANNEL_OPEN_TIMEOUT_MS = 5_000;
const FOREGROUND_INPUT_PROBE_MS = 1_500;
// A browser fetch can remain pending indefinitely when the local tunnel, worker, or SFU drops
// while a tab is backgrounded. Explicit close uses a bounded wait, while reconnect cleanup
// relies on the API transport timeout so provider mutations remain strictly serialized.
const SESSION_CLEANUP_TIMEOUT_MS = 5_000;
const NEGOTIATION_PHASE_TIMEOUT_MS = 15_000;

const isMissingPublisherTrackError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const normalized = message.toLowerCase();
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  return (
    code === 'publisher_not_ready' ||
    normalized.includes('not_found_track') ||
    normalized.includes('track not found') ||
    normalized.includes('no ready publisher')
  );
};

export type CloudflareRealtimeViewerOptions = {
  api: CloudflareRealtimeSessionApi;
  correlationId: string;
  createPeer?: (configuration: RTCConfiguration) => RTCPeerConnection;
  getSource: () => Promise<CloudflareRealtimeSource>;
  onCursor?: (cursor: unknown) => void;
  onDisconnectDiagnostic?: (diagnostic: CloudflareRealtimeDisconnectDiagnostic) => void;
  onInputStateChange?: (ready: boolean) => void;
  onInputControlState?: (state: RemoteDesktopInputControlState) => void;
  onPeer?: (peer: RTCPeerConnection | null) => void;
  onSession?: (sessionId: string) => void;
  onStateChange?: (state: CloudflareRealtimeState) => void;
  onStream?: (stream: MediaStream | null) => void;
  viewerEmail?: string | null;
};

export type CloudflareRealtimeViewerEventHandlers = Pick<
  CloudflareRealtimeViewerOptions,
  | 'onCursor'
  | 'onDisconnectDiagnostic'
  | 'onInputStateChange'
  | 'onInputControlState'
  | 'onPeer'
  | 'onSession'
  | 'onStateChange'
  | 'onStream'
>;

export class CloudflareRealtimeViewer {
  private readonly options: CloudflareRealtimeViewerOptions;
  private readonly createPeer: (configuration: RTCConfiguration) => RTCPeerConnection;
  private peer: RTCPeerConnection | null = null;
  private remoteStream: MediaStream | null = null;
  private inputChannel: RTCDataChannel | null = null;
  private sessionId: string | null = null;
  private publisherSessionId: string | null = null;
  private canReplyGranted = false;
  private grantReplyOperation: { sessionId: string; promise: Promise<void> } | null = null;
  private lastControlState: RemoteDesktopInputControlState | null = null;
  private controlPlanePromise: Promise<void> | null = null;
  private reconnectTimer: number | null = null;
  private reconnectPromise: Promise<void> | null = null;
  private connectPromise: Promise<void> | null = null;
  private reconnectAttempt = 0;
  private closed = false;
  private inputHeartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private inputControlHelloTimer: ReturnType<typeof setTimeout> | null = null;
  private inputControlReadyTimer: ReturnType<typeof setTimeout> | null = null;
  private inputChannelOpenTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingInputHeartbeat: { nonce: string; sentAt: number } | null = null;
  private controlRestartPromise: Promise<void> | null = null;
  private inputHeartbeatSequence = 0;
  private inputControlProtocolEnabled = false;
  private inputDeliveryReady = false;
  private pendingTakeControl = false;
  private takeControlRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private helloSendCount = 0;
  private lastNotControllerAckLogAt = 0;
  private lastHostMessageAt = 0;
  private missedHeartbeats = 0;
  private heartbeatWatchdog: ReturnType<typeof setTimeout> | null = null;
  private foregroundInputProbeTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingReliableInputAcks = new Map<string, number>();
  private pendingReliableInputPayloads = new Map<string, Record<string, unknown>>();
  private pendingReliableInputAckTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private receivedReliableInputAcks = new Set<string>();
  private reliableDeliveryFailureHandlers = new Set<(payload: Record<string, unknown>) => void>();

  get lastHostMessageAtMs(): number {
    return this.lastHostMessageAt;
  }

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
        if (viewer.closed) {
          return 'closed';
        }
        if (viewer.inputChannel?.readyState === 'open' && viewer.inputDeliveryReady) {
          return 'open';
        }
        if (viewer.inputChannel && viewer.inputChannel.readyState !== 'closed') {
          return 'connecting';
        }
        return 'closed';
      },
      send(payload: string) {
        if (viewer.inputChannel?.readyState !== 'open' || !viewer.inputDeliveryReady) {
          throw new Error('Cloudflare Realtime input delivery is not ready');
        }
        const stamped = viewer.stampViewerIdentity(payload);
        viewer.inputChannel.send(stamped);
        if (viewer.inputControlProtocolEnabled) {
          try {
            // Keep the caller's schema-valid packet for authenticated fallback. The stamped
            // DataChannel envelope includes viewer ownership fields that are transport metadata
            // and must never be replayed across the strict HTTP tool boundary.
            const packet = JSON.parse(payload) as Record<string, unknown>;
            if (
              typeof packet.inputDebugId === 'string' &&
              packet.type !== 'move' &&
              packet.type !== 'mouseDrag' &&
              packet.type !== 'scroll'
            ) {
              viewer.trackReliableInput(packet.inputDebugId, packet);
            }
          } catch {
            // Non-JSON control payloads are not reliable input packets.
          }
        }
      },
      subscribeReliableDeliveryFailures(handler) {
        viewer.reliableDeliveryFailureHandlers.add(handler);
        return () => viewer.reliableDeliveryFailureHandlers.delete(handler);
      },
      close() {
        void viewer.close();
      },
    };
  }

  private trackReliableInput(inputDebugId: string, payload: Record<string, unknown>): void {
    this.clearReliableInputTracking(inputDebugId);
    this.pendingReliableInputAcks.set(inputDebugId, Date.now());
    this.pendingReliableInputPayloads.set(inputDebugId, payload);
    const timer = globalThis.setTimeout(() => {
      if (!this.pendingReliableInputPayloads.has(inputDebugId)) return;
      const pendingPayload = this.pendingReliableInputPayloads.get(inputDebugId);
      this.clearReliableInputTracking(inputDebugId);
      console.warn('[CloudflareRealtimeViewer] Reliable input dispatch acknowledgement timed out', {
        correlationId: this.options.correlationId,
        sessionId: this.sessionId,
        inputDebugId,
        type: pendingPayload?.type,
      });
      if (pendingPayload) this.emitReliableDeliveryFailure(pendingPayload);
    }, RELIABLE_INPUT_ACK_TIMEOUT_MS);
    timer.unref?.();
    this.pendingReliableInputAckTimers.set(inputDebugId, timer);
  }

  private markReliableInputReceived(inputDebugId: string): void {
    if (!this.pendingReliableInputPayloads.has(inputDebugId)) return;
    this.receivedReliableInputAcks.add(inputDebugId);
    const timer = this.pendingReliableInputAckTimers.get(inputDebugId);
    if (timer != null) globalThis.clearTimeout(timer);
    this.pendingReliableInputAckTimers.delete(inputDebugId);
  }

  private clearReliableInputTracking(inputDebugId: string): void {
    this.pendingReliableInputAcks.delete(inputDebugId);
    this.pendingReliableInputPayloads.delete(inputDebugId);
    const timer = this.pendingReliableInputAckTimers.get(inputDebugId);
    if (timer != null) globalThis.clearTimeout(timer);
    this.pendingReliableInputAckTimers.delete(inputDebugId);
    this.receivedReliableInputAcks.delete(inputDebugId);
  }

  private emitReliableDeliveryFailure(payload: Record<string, unknown>): void {
    for (const handler of this.reliableDeliveryFailureHandlers) {
      try {
        handler(payload);
      } catch (error) {
        console.warn('[CloudflareRealtimeViewer] Reliable input fallback handler failed', error);
      }
    }
  }

  get isReusable(): boolean {
    return !this.closed && this.peer?.signalingState !== 'closed';
  }

  replaceEventHandlers(handlers: CloudflareRealtimeViewerEventHandlers): void {
    this.options.onCursor = handlers.onCursor;
    this.options.onDisconnectDiagnostic = handlers.onDisconnectDiagnostic;
    this.options.onInputStateChange = handlers.onInputStateChange;
    this.options.onInputControlState = handlers.onInputControlState;
    this.options.onPeer = handlers.onPeer;
    this.options.onSession = handlers.onSession;
    this.options.onStateChange = handlers.onStateChange;
    this.options.onStream = handlers.onStream;

    handlers.onPeer?.(this.peer);
    if (this.sessionId) {
      handlers.onSession?.(this.sessionId);
    }
    handlers.onStream?.(this.remoteStream);
    handlers.onInputStateChange?.(this.inputDeliveryReady);
    if (this.lastControlState) {
      handlers.onInputControlState?.(this.lastControlState);
    }
    handlers.onStateChange?.(
      this.closed
        ? 'closed'
        : this.peer?.connectionState === 'connected'
          ? 'connected'
          : this.peer
            ? 'connecting'
            : 'reconnecting'
    );
  }

  detachEventHandlers(): void {
    this.options.onCursor = undefined;
    this.options.onDisconnectDiagnostic = undefined;
    this.options.onInputStateChange = undefined;
    this.options.onInputControlState = undefined;
    this.options.onPeer = undefined;
    this.options.onSession = undefined;
    this.options.onStateChange = undefined;
    this.options.onStream = undefined;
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
      if (!isMissingPublisherTrackError(error)) {
        this.emitDisconnectDiagnostic(
          reconnecting ? 'reconnect-attempt-failed' : 'connect-failed',
          {
            error,
          }
        );
      }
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
    const previousSessionId = this.sessionId;
    this.sessionId = null;
    this.disposePeer();
    if (previousSessionId) {
      // Cloudflare serializes mutations per realtime session. Starting the replacement while
      // close is still in flight lets a late canReply grant or renegotiation target the retired
      // session and can make the SFU reject both generations. The public API request already has
      // its own network timeout, so await its actual settlement instead of racing it with a short
      // client-only timeout that leaves the request running in the background.
      await this.grantReplyOperation?.promise;
      await (this.options.api.closeSession?.(previousSessionId) ?? Promise.resolve()).catch(
        error => {
          console.warn(
            '[CloudflareRealtimeViewer] Previous viewer cleanup failed before reconnect',
            { previousSessionId, error }
          );
        }
      );
    }
    const sourcePromise = this.resolveSourceAfterSession();
    // Source discovery intentionally overlaps viewer-session creation. If session creation fails,
    // connectInternal exits before awaiting this promise; observe its eventual rejection now so a
    // later close/reparent cannot surface an unhandled cancellation in the UI.
    void sourcePromise.catch(() => undefined);
    const session = await this.withTimeout(
      this.options.api.createSession({
        correlationId: this.options.correlationId,
        role: 'viewer',
      }),
      NEGOTIATION_PHASE_TIMEOUT_MS,
      'create viewer session'
    );
    this.sessionId = session.sessionId;
    this.options.onSession?.(session.sessionId);
    let source: CloudflareRealtimeSource;
    try {
      source = await sourcePromise;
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
    this.publisherSessionId = source.publisherSessionId;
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
        this.remoteStream = event.streams[0] ?? new MediaStream([event.track]);
        this.options.onStream?.(this.remoteStream);
      }
    });
    // Cloudflare permits the DataChannel transport to be established once per provider session.
    // Do it while this shared visual peer is still fresh, before video negotiation. Re-establishing
    // SCTP after tracks are attached makes Cloudflare reject the combined SDP as decoding_error.
    if (CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED) {
      try {
        await this.withTimeout(
          this.ensureControlPlane(),
          NEGOTIATION_PHASE_TIMEOUT_MS,
          'establish viewer control plane'
        );
      } catch (error) {
        // Input is an optional capability of the visual session. A stale or exclusively-owned
        // publisher DataChannel must not prevent the independently healthy desktop video track
        // from attaching. Keep the peer/session and allow the normal control recovery path to
        // retry later without replacing the publisher or capture.
        console.warn('[CloudflareRealtimeViewer] Continuing without remote input control', {
          correlationId: this.options.correlationId,
          sessionId: session.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
        this.options.onInputStateChange?.(false);
      }
    }
    const tracksResponse = await this.withTimeout(
      this.options.api.addTracks({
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
      }),
      NEGOTIATION_PHASE_TIMEOUT_MS,
      'subscribe to publisher video'
    );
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
    await this.withTimeout(
      applyCloudflareRemoteOffer(this.options.api, peer, session.sessionId, tracksResponse),
      NEGOTIATION_PHASE_TIMEOUT_MS,
      'apply publisher video offer'
    );
    this.options.onStateChange?.('connected');
    this.reconnectAttempt = 0;

    // Input and video share one Cloudflare peer because SCTP can be established
    // only once per viewer session. Protocol-level hiccups can keep decoded video,
    // but a channel that never opens or closes requires a fresh subscriber session.
    // The persistent device publisher/capture is not replaced.
  }

  private ensureControlPlane(): Promise<void> {
    if (this.controlPlanePromise) return this.controlPlanePromise;
    if (this.inputChannel) return Promise.resolve();
    this.controlPlanePromise = this.establishControlPlane().finally(() => {
      this.controlPlanePromise = null;
    });
    return this.controlPlanePromise;
  }

  private async establishControlPlane(): Promise<void> {
    const peer = this.peer;
    const sessionId = this.sessionId;
    if (!peer || !sessionId || this.closed) {
      throw new Error('Cloudflare Realtime visual session is not connected');
    }
    try {
      await establishCloudflareDataChannelTransport(this.options.api, peer, sessionId, {
        createBootstrapChannel: false,
        providerOffer: true,
      });
      if (peer !== this.peer || sessionId !== this.sessionId || this.closed) return;
      const publisherSessionId = this.publisherSessionId;
      if (!publisherSessionId) {
        throw new Error('Cloudflare Realtime publisher source is not ready');
      }
      // Attach without claiming the publisher channel's single reply slot. A different
      // browser may already control this desktop, and Cloudflare rejects a second remote
      // attachment that asks for canReply during creation. Once this negotiated channel is
      // open, maybeGrantInputReply uses the existing ownership flow to claim or transfer
      // control independently of the video subscription.
      const claimReply = false;
      const channelResponse = await this.options.api.addDataChannels({
        sessionId,
        dataChannels: [
          {
            location: 'remote',
            sessionId: publisherSessionId,
            dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
            canReply: claimReply,
          },
        ],
      });
      if (peer !== this.peer || sessionId !== this.sessionId || this.closed) return;
      const input =
        channelResponse.dataChannels.find(
          channel => channel.dataChannelName === CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL
        ) ?? channelResponse.dataChannels[0];
      if (!input) {
        throw new Error('Cloudflare Realtime did not attach the remote desktop input channel');
      }
      if (claimReply) {
        this.canReplyGranted = true;
      }
      const inputChannel = peer.createDataChannel(CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL, {
        negotiated: true,
        id: input.id,
        ordered: true,
      });
      this.inputChannel = inputChannel;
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
      await renegotiateCloudflareDataChannelTransport(this.options.api, peer, sessionId);
      if (
        peer !== this.peer ||
        sessionId !== this.sessionId ||
        inputChannel !== this.inputChannel ||
        this.closed
      )
        return;
      const sendControlHello = () => {
        if (inputChannel !== this.inputChannel || inputChannel.readyState !== 'open') {
          return;
        }
        if (this.inputControlHelloTimer != null) {
          globalThis.clearTimeout(this.inputControlHelloTimer);
          this.inputControlHelloTimer = null;
        }
        if (!this.canReplyGranted) {
          if (!this.shouldGrantInputReply(this.lastControlState)) {
            return;
          }
          // canReply controls the publisher-to-viewer response direction, not the
          // viewer-to-publisher input path. Grant it in parallel so the host can
          // receive the first hello (and accept input) immediately when SCTP opens
          // instead of waiting for another public API round trip first.
          void this.maybeGrantInputReply(this.lastControlState);
        }
        const hello: RemoteDesktopInputControlHello = {
          type: 'inputControlHello',
          protocolVersion: 2,
          sentAt: Date.now(),
          ...(this.sessionId ? { viewerSessionId: this.sessionId } : {}),
          ...(this.options.viewerEmail ? { email: this.options.viewerEmail } : {}),
        };
        this.helloSendCount += 1;
        if (this.helloSendCount === 1 || this.helloSendCount % 5 === 0) {
          console.info('[CloudflareRealtimeViewer] Sending input hello', {
            correlationId: this.options.correlationId,
            sessionId: this.sessionId,
            attempt: this.helloSendCount,
            hasViewerEmail: Boolean(this.options.viewerEmail),
            pendingTakeControl: this.pendingTakeControl,
            protocolEnabled: this.inputControlProtocolEnabled,
          });
        }
        try {
          inputChannel.send(JSON.stringify(hello));
        } catch (error) {
          console.warn('[CloudflareRealtimeViewer] Input hello send failed', {
            correlationId: this.options.correlationId,
            sessionId: this.sessionId,
            error,
          });
        }
        this.inputControlHelloTimer = globalThis.setTimeout(
          sendControlHello,
          INPUT_CONTROL_HELLO_RETRY_MS
        );
      };
      const startControlHandshake = () => {
        if (this.inputChannelOpenTimer != null) {
          globalThis.clearTimeout(this.inputChannelOpenTimer);
          this.inputChannelOpenTimer = null;
        }
        console.info('[CloudflareRealtimeViewer] Input channel open, starting handshake', {
          correlationId: this.options.correlationId,
          sessionId: this.sessionId,
          channelState: inputChannel.readyState,
          hasViewerEmail: Boolean(this.options.viewerEmail),
          pendingTakeControl: this.pendingTakeControl,
        });
        this.inputDeliveryReady = false;
        this.options.onInputStateChange?.(false);
        sendControlHello();
        this.flushTakeControl();
      };
      if (inputChannel.readyState === 'open') {
        startControlHandshake();
      } else {
        inputChannel.addEventListener('open', startControlHandshake, { once: true });
        this.inputChannelOpenTimer = globalThis.setTimeout(() => {
          if (
            !this.closed &&
            inputChannel === this.inputChannel &&
            inputChannel.readyState !== 'open'
          ) {
            console.warn('[CloudflareRealtimeViewer] Input channel never opened', {
              correlationId: this.options.correlationId,
              sessionId: this.sessionId,
              channelState: inputChannel.readyState,
              visibilityState: typeof document === 'undefined' ? null : document.visibilityState,
            });
            void this.restartControlPlane('input-never-opened');
          }
        }, INPUT_CHANNEL_OPEN_TIMEOUT_MS);
      }
    } catch (error) {
      this.disposeControlPlane();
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
        return await this.withTimeout(
          this.options.getSource(),
          NEGOTIATION_PHASE_TIMEOUT_MS,
          'resolve publisher source'
        );
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('Cloudflare Realtime publisher source did not become ready');
  }

  private async delay(ms: number): Promise<void> {
    await new Promise(resolve => globalThis.setTimeout(resolve, ms));
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number, phase: string): Promise<T> {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timeoutId = globalThis.setTimeout(
            () => reject(new Error(`Cloudflare Realtime timed out while trying to ${phase}`)),
            timeoutMs
          );
        }),
      ]);
    } finally {
      if (timeoutId != null) {
        globalThis.clearTimeout(timeoutId);
      }
    }
  }

  private clearInputHeartbeat(): void {
    if (this.inputHeartbeatTimer != null) {
      globalThis.clearTimeout(this.inputHeartbeatTimer);
      this.inputHeartbeatTimer = null;
    }
    if (this.heartbeatWatchdog != null) {
      globalThis.clearTimeout(this.heartbeatWatchdog);
      this.heartbeatWatchdog = null;
    }
    this.pendingInputHeartbeat = null;
  }

  private noteHostMessage(): void {
    this.lastHostMessageAt = Date.now();
    this.missedHeartbeats = 0;
  }

  private startInputHeartbeat(channel: RTCDataChannel): void {
    this.clearInputHeartbeat();
    const tick = () => {
      if (
        this.closed ||
        !this.canReplyGranted ||
        channel !== this.inputChannel ||
        channel.readyState !== 'open'
      ) {
        return;
      }
      const now = Date.now();
      const droppedAckIds = pruneTimedOutReliableInputAcks(
        this.pendingReliableInputAcks,
        now,
        INPUT_HEARTBEAT_TIMEOUT_MS
      );
      if (droppedAckIds.length > 0) {
        console.warn('[CloudflareRealtimeViewer] Reliable input acknowledgement timed out', {
          correlationId: this.options.correlationId,
          sessionId: this.sessionId,
          droppedAckCount: droppedAckIds.length,
          pendingAckCount: this.pendingReliableInputAcks.size,
          bufferedAmount: channel.bufferedAmount,
        });
      }
      if (
        !this.pendingInputHeartbeat &&
        channel.bufferedAmount === 0 &&
        this.pendingReliableInputAcks.size === 0
      ) {
        const heartbeat = {
          type: 'inputPing' as const,
          nonce: `${now.toString(36)}-${++this.inputHeartbeatSequence}`,
          sentAt: now,
        };
        try {
          channel.send(JSON.stringify(heartbeat));
          this.pendingInputHeartbeat = heartbeat;
          if (this.heartbeatWatchdog != null) {
            globalThis.clearTimeout(this.heartbeatWatchdog);
          }
          this.heartbeatWatchdog = globalThis.setTimeout(() => {
            if (this.pendingInputHeartbeat?.nonce !== heartbeat.nonce) {
              return;
            }
            this.pendingInputHeartbeat = null;
            this.missedHeartbeats += 1;
            const idleChannel = channel.bufferedAmount === 0;
            console.warn('[CloudflareRealtimeViewer] Input heartbeat timed out', {
              correlationId: this.options.correlationId,
              sessionId: this.sessionId,
              missedHeartbeats: this.missedHeartbeats,
              bufferedAmount: channel.bufferedAmount,
              idleChannel,
            });
            // readyState=open only proves that the browser accepted the local SCTP write.
            // Cloudflare can revoke this viewer session's reply grant when another tab attaches,
            // while send() keeps succeeding and silently drops every click/key before the host.
            // A nonce-matched pong is the authoritative viewer -> publisher delivery proof.
            // Disable this transport immediately so input uses the authenticated HTTP fallback
            // while the exact viewer-session grant is refreshed.
            this.canReplyGranted = false;
            this.inputDeliveryReady = false;
            this.options.onInputStateChange?.(false);
            void this.maybeGrantInputReply(this.lastControlState, { force: true }).then(() => {
              if (
                !this.closed &&
                this.canReplyGranted &&
                channel === this.inputChannel &&
                channel.readyState === 'open'
              ) {
                this.startInputHeartbeat(channel);
              }
            });
          }, INPUT_HEARTBEAT_TIMEOUT_MS);
        } catch (error) {
          console.warn('[CloudflareRealtimeViewer] Input heartbeat send failed', {
            correlationId: this.options.correlationId,
            sessionId: this.sessionId,
            error,
            bufferedAmount: channel.bufferedAmount,
          });
          this.pendingInputHeartbeat = null;
          this.inputHeartbeatTimer = globalThis.setTimeout(tick, INPUT_HEARTBEAT_INTERVAL_MS);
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
      this.noteHostMessage();
      console.info('[CloudflareRealtimeViewer] Input heartbeat protocol enabled', {
        correlationId: this.options.correlationId,
        sessionId: this.sessionId,
        protocolVersion: (message as RemoteDesktopInputControlReady).protocolVersion,
        canReplyGranted: this.canReplyGranted,
      });
      if (this.canReplyGranted) {
        this.startInputHeartbeat(channel);
      }
      return;
    }
    if (message.type === 'inputAck') {
      this.noteHostMessage();
      const ack = message as RemoteDesktopInputAck;
      if (ack.status === 'received' && typeof ack.inputDebugId === 'string') {
        this.markReliableInputReceived(ack.inputDebugId);
        return;
      }
      const failedPayload =
        typeof ack.inputDebugId === 'string'
          ? this.pendingReliableInputPayloads.get(ack.inputDebugId)
          : undefined;
      if (typeof ack.inputDebugId === 'string') this.clearReliableInputTracking(ack.inputDebugId);
      if (ack.status === 'failed' && failedPayload) {
        this.emitReliableDeliveryFailure(failedPayload);
      }
      if (ack.status === 'dropped-stale') {
        console.warn('[CloudflareRealtimeViewer] Host dropped stale reliable input', {
          correlationId: this.options.correlationId,
          inputDebugId: ack.inputDebugId,
          seq: ack.seq,
          hostReceivedAt: ack.hostReceivedAt,
        });
      }
      if (ack.status === 'not-controller') {
        const now = Date.now();
        if (now - this.lastNotControllerAckLogAt >= 2_000) {
          this.lastNotControllerAckLogAt = now;
          console.warn(
            '[CloudflareRealtimeViewer] Host rejected input; this viewer is not controller',
            {
              correlationId: this.options.correlationId,
              sessionId: this.sessionId,
              inputDebugId: ack.inputDebugId,
              seq: ack.seq,
              pendingTakeControl: this.pendingTakeControl,
            }
          );
        }
      }
      return;
    }
    if (
      message.type === 'inputPong' &&
      typeof (message as RemoteDesktopInputHeartbeatReply).nonce === 'string' &&
      this.pendingInputHeartbeat?.nonce === (message as RemoteDesktopInputHeartbeatReply).nonce
    ) {
      this.noteHostMessage();
      this.pendingInputHeartbeat = null;
      this.inputDeliveryReady = true;
      this.options.onInputStateChange?.(true);
      return;
    }
    if (message.type === 'inputControlState') {
      this.noteHostMessage();
      const state = message as RemoteDesktopInputControlState;
      console.info('[CloudflareRealtimeViewer] Input control state', {
        correlationId: this.options.correlationId,
        sessionId: this.sessionId,
        hasControl: state.hasControl,
        ownerEmail: state.ownerEmail ?? null,
        ownerViewerSessionId: state.ownerViewerSessionId,
        connectedEmails: state.connectedEmails,
        pendingTakeControl: this.pendingTakeControl,
      });
      this.lastControlState = state;
      const hasControl = viewerHasRemoteDesktopControl({
        ownerEmail: state.ownerEmail ?? null,
        ownerViewerSessionId: state.ownerViewerSessionId,
        viewerEmail: this.options.viewerEmail,
        viewerSessionId: this.sessionId ?? '',
        liveViewerCount: Math.max(
          1,
          typeof state.connectedViewerCount === 'number' ? state.connectedViewerCount : 0,
          state.connectedEmails.length
        ),
      });
      if (hasControl) {
        this.pendingTakeControl = false;
        this.clearTakeControlRetry();
      }
      this.options.onInputControlState?.({ ...state, hasControl });
      void this.maybeGrantInputReply(state).then(() => {
        if (this.canReplyGranted && this.inputControlProtocolEnabled && this.inputChannel) {
          this.startInputHeartbeat(this.inputChannel);
        }
      });
    }
  }

  takeControl(): void {
    if (this.closed) {
      return;
    }
    this.pendingTakeControl = true;
    console.info('[CloudflareRealtimeViewer] Take control requested', {
      correlationId: this.options.correlationId,
      sessionId: this.sessionId,
      channelState: this.inputChannel?.readyState ?? null,
      protocolEnabled: this.inputControlProtocolEnabled,
    });
    void this.maybeGrantInputReply(this.lastControlState).then(() => {
      this.flushTakeControl();
      this.scheduleTakeControlRetry();
      if (this.canReplyGranted && this.inputControlProtocolEnabled && this.inputChannel) {
        this.startInputHeartbeat(this.inputChannel);
      }
    });
  }

  nudgeInputHandshake(options?: { recoverStaleInput?: boolean }): void {
    if (this.closed) {
      return;
    }
    const recoverStaleInput = options?.recoverStaleInput !== false;
    const channel = this.inputChannel;
    const peerState = this.peer?.connectionState ?? null;
    console.info('[CloudflareRealtimeViewer] Nudging input handshake', {
      correlationId: this.options.correlationId,
      sessionId: this.sessionId,
      channelState: channel?.readyState ?? null,
      connectionState: peerState,
      protocolEnabled: this.inputControlProtocolEnabled,
      pendingTakeControl: this.pendingTakeControl,
      recoverStaleInput,
    });
    if (peerState === 'failed') {
      this.scheduleReconnect(0, 'peer-connection-failed');
      return;
    }
    if (!channel || channel.readyState !== 'open') {
      void this.restartControlPlane(channel ? 'input-never-opened' : 'input-channel-closed');
      return;
    }
    // A hidden tab can freeze SCTP while readyState stays open and skip heartbeats.
    // Always re-hello with this viewer id so the publisher reattaches control.
    const hello: RemoteDesktopInputControlHello = {
      type: 'inputControlHello',
      protocolVersion: 2,
      sentAt: Date.now(),
      ...(this.sessionId ? { viewerSessionId: this.sessionId } : {}),
      ...(this.options.viewerEmail ? { email: this.options.viewerEmail } : {}),
    };
    try {
      channel.send(JSON.stringify(hello));
    } catch (error) {
      console.warn('[CloudflareRealtimeViewer] Foreground input hello failed', {
        correlationId: this.options.correlationId,
        sessionId: this.sessionId,
        error,
      });
      void this.restartControlPlane('input-channel-error');
      return;
    }
    if (this.shouldGrantInputReply(this.lastControlState)) {
      void this.maybeGrantInputReply(this.lastControlState, { force: true });
    }
    this.flushTakeControl();
    if (this.canReplyGranted || this.shouldGrantInputReply(this.lastControlState)) {
      this.startInputHeartbeat(channel);
    }
    if (!recoverStaleInput) {
      return;
    }
    const hostMessageAtNudge = this.lastHostMessageAt;
    if (this.foregroundInputProbeTimer != null) {
      globalThis.clearTimeout(this.foregroundInputProbeTimer);
    }
    this.foregroundInputProbeTimer = globalThis.setTimeout(() => {
      this.foregroundInputProbeTimer = null;
      if (this.closed || this.inputChannel !== channel) {
        return;
      }
      if (this.lastHostMessageAt > hostMessageAtNudge) {
        return;
      }
      console.warn('[CloudflareRealtimeViewer] Input stayed silent after foreground nudge', {
        correlationId: this.options.correlationId,
        sessionId: this.sessionId,
        channelState: channel.readyState,
        bufferedAmount: channel.bufferedAmount,
        connectionState: this.peer?.connectionState ?? null,
      });
      void this.restartControlPlane('input-foreground-stale');
    }, FOREGROUND_INPUT_PROBE_MS);
  }

  private flushTakeControl(): void {
    const channel = this.inputChannel;
    if (!this.pendingTakeControl || !channel || channel.readyState !== 'open') {
      if (this.pendingTakeControl) {
        console.info('[CloudflareRealtimeViewer] Take control queued until input channel opens', {
          correlationId: this.options.correlationId,
          sessionId: this.sessionId,
          channelState: channel?.readyState ?? null,
        });
      }
      return;
    }
    const packet: RemoteDesktopInputTakeControl = {
      type: 'takeControl',
      sentAt: Date.now(),
      ...(this.sessionId ? { viewerSessionId: this.sessionId } : {}),
      ...(this.options.viewerEmail ? { email: this.options.viewerEmail } : {}),
    };
    channel.send(JSON.stringify(packet));
  }

  private clearTakeControlRetry(): void {
    if (this.takeControlRetryTimer == null) {
      return;
    }
    globalThis.clearTimeout(this.takeControlRetryTimer);
    this.takeControlRetryTimer = null;
  }

  private scheduleTakeControlRetry(): void {
    if (this.closed || !this.pendingTakeControl || this.takeControlRetryTimer != null) {
      return;
    }
    this.takeControlRetryTimer = globalThis.setTimeout(() => {
      this.takeControlRetryTimer = null;
      if (this.closed || !this.pendingTakeControl) {
        return;
      }
      this.nudgeInputHandshake({ recoverStaleInput: false });
      this.scheduleTakeControlRetry();
    }, TAKE_CONTROL_RETRY_MS);
  }

  private stampViewerIdentity(payload: string): string {
    if (!this.sessionId || payload === 'ack') return payload;
    try {
      const packet = JSON.parse(payload) as Record<string, unknown>;
      if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return payload;
      if (typeof packet.viewerSessionId !== 'string' || !packet.viewerSessionId.trim()) {
        packet.viewerSessionId = this.sessionId;
      }
      return JSON.stringify(packet);
    } catch {
      return payload;
    }
  }

  private shouldGrantInputReply(state: RemoteDesktopInputControlState | null): boolean {
    if (this.pendingTakeControl) return true;
    if (!state) {
      // First handshake has to claim reply access so hello/heartbeats can leave
      // this subscriber. Later state from the publisher revokes that if another
      // viewer already owns the mouse.
      return true;
    }
    return viewerReclaimsRemoteDesktopControlOnHello({
      connectedEmails: state.connectedEmails,
      ownerEmail: state.ownerEmail ?? null,
      ownerViewerSessionId: state.ownerViewerSessionId,
      viewerEmail: this.options.viewerEmail,
      viewerSessionId: this.sessionId ?? '',
    });
  }

  private async maybeGrantInputReply(
    state: RemoteDesktopInputControlState | null,
    options?: { force?: boolean }
  ): Promise<void> {
    if (this.closed || !this.shouldGrantInputReply(state)) return;
    if (this.canReplyGranted && !options?.force) return;
    const existingGrant = this.grantReplyOperation;
    if (existingGrant?.sessionId === this.sessionId) {
      // `force` means a settled grant may be refreshed. It must never duplicate the same
      // in-flight provider mutation, which was the source of paired 502s and reconnect storms.
      await existingGrant.promise;
      return;
    }
    const update = this.options.api.updateDataChannels;
    const publisherSessionId = this.publisherSessionId;
    const sessionId = this.sessionId;
    if (!update || !publisherSessionId || !sessionId) {
      this.canReplyGranted = true;
      return;
    }
    const operation = {
      sessionId,
      promise: Promise.resolve(),
    };
    operation.promise = (async () => {
      await update({
        sessionId,
        dataChannels: [
          {
            location: 'remote',
            sessionId: publisherSessionId,
            dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
            canReply: true,
          },
        ],
      });
      if (!this.closed && this.sessionId === sessionId) {
        this.canReplyGranted = true;
      }
    })()
      .catch(error => {
        if (this.closed || this.sessionId !== sessionId) {
          return;
        }
        console.warn('[CloudflareRealtimeViewer] Failed to grant input channel reply', error);
        this.emitDisconnectDiagnostic('input-reply-grant-failed', { error });
        void this.restartControlPlane('input-reply-grant-failed');
      })
      .finally(() => {
        if (this.grantReplyOperation === operation) {
          this.grantReplyOperation = null;
        }
      });
    this.grantReplyOperation = operation;
    await operation.promise;
  }

  private restartControlPlane(reason: string): Promise<void> {
    if (this.controlRestartPromise) {
      return this.controlRestartPromise;
    }
    this.controlRestartPromise = (async () => {
      this.clearInputHeartbeat();
      this.emitDisconnectDiagnostic(reason, { peer: this.peer });
      if (shouldDisposeCloudflareRealtimeInputOnControlFailure(reason)) {
        this.disposeControlPlane();
      }
      if (!this.closed && shouldReplaceCloudflareRealtimeMediaSession(reason)) {
        this.scheduleReconnect(0, reason);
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

  private scheduleReconnect(delayMs?: number, reason = 'reconnect-retry'): void {
    if (this.closed) {
      return;
    }
    if (reason === 'peer-connection-failed') {
      this.clearReconnectTimer();
    }
    if (this.reconnectTimer != null) {
      return;
    }
    if (!shouldReplaceCloudflareRealtimeMediaSession(reason)) {
      return;
    }
    this.options.onStateChange?.('reconnecting');
    const retryDelayMs =
      delayMs ?? Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_DELAY_MS * 2 ** this.reconnectAttempt);
    if (reason === 'reconnect-retry') {
      this.emitDisconnectDiagnostic(reason, { delayMs: retryDelayMs });
    }
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed) {
        return;
      }
      if (this.reconnectPromise || this.connectPromise) {
        // A control failure can arrive while the initial visual negotiation (or an earlier
        // replacement) is still settling. Dropping the retry here leaves video alive with a
        // permanently closed input channel until the page is refreshed. Keep one deferred retry
        // armed so the shared media/control peer is replaced as soon as the in-flight attempt
        // finishes.
        this.scheduleReconnect(RECONNECT_DELAY_MS, reason);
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
    this.disposeControlPlane();
    this.peer = null;
    this.remoteStream = null;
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
    if (this.inputChannelOpenTimer != null) {
      globalThis.clearTimeout(this.inputChannelOpenTimer);
      this.inputChannelOpenTimer = null;
    }
    this.clearInputHeartbeat();
    if (this.foregroundInputProbeTimer != null) {
      globalThis.clearTimeout(this.foregroundInputProbeTimer);
      this.foregroundInputProbeTimer = null;
    }
    this.inputControlProtocolEnabled = false;
    this.inputDeliveryReady = false;
    this.helloSendCount = 0;
    this.canReplyGranted = false;
    this.lastControlState = null;
    this.options.onInputStateChange?.(false);
    for (const [inputDebugId, payload] of this.pendingReliableInputPayloads) {
      // A packet with a receipt ACK is already owned by the publisher. Replaying it
      // during control-plane replacement can duplicate typing across app processes.
      if (!this.receivedReliableInputAcks.has(inputDebugId)) {
        this.emitReliableDeliveryFailure(payload);
      }
    }
    this.pendingReliableInputAcks.clear();
    this.pendingReliableInputPayloads.clear();
    this.receivedReliableInputAcks.clear();
    for (const timer of this.pendingReliableInputAckTimers.values()) {
      globalThis.clearTimeout(timer);
    }
    this.pendingReliableInputAckTimers.clear();
    this.inputChannel?.close();
    this.inputChannel = null;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.clearTakeControlRetry();
    if (this.foregroundInputProbeTimer != null) {
      globalThis.clearTimeout(this.foregroundInputProbeTimer);
      this.foregroundInputProbeTimer = null;
    }
    this.reconnectAttempt = 0;
    if (this.reconnectTimer != null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const sessionId = this.sessionId;
    this.sessionId = null;
    this.disposePeer();
    this.reliableDeliveryFailureHandlers.clear();
    if (sessionId) {
      await this.withTimeout(
        this.options.api.closeSession?.(sessionId) ?? Promise.resolve(),
        SESSION_CLEANUP_TIMEOUT_MS,
        'close viewer session'
      ).catch(error => {
        console.warn('[CloudflareRealtimeViewer] Viewer cleanup timed out during close', {
          sessionId,
          error,
        });
      });
    }
    this.options.onStateChange?.('closed');
  }
}
