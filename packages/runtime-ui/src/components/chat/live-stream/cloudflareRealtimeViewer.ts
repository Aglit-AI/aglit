import { requireProviderMediaFanout, isProviderMediaFanoutEnabled } from '../../../../../desktop-app/shared/remote-media/remote-media-transport-policy';
import {
  applyCloudflareRemoteOffer,
  establishCloudflareDataChannelTransport,
  renegotiateCloudflareDataChannelTransport,
} from './cloudflareRealtimePeer';
import {
  CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED,
  INPUT_HEARTBEAT_TIMEOUT_MS,
  CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
  CLOUDFLARE_REMOTE_DESKTOP_VIEWER_INPUT_CHANNEL,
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
  type RemoteDesktopInputControlRevoked,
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
import { viewerHasRemoteDesktopControl } from './remoteDesktopInputControl';

const RECONNECT_DELAY_MS = 1_500;
const RECONNECT_MAX_DELAY_MS = 15_000;
const SOURCE_RETRY_DELAYS_MS = [0] as const;
const MISSING_TRACK_RETRY_DELAYS_MS = [1_500, 3_000, 6_000, 10_000] as const;
const INPUT_HEARTBEAT_INTERVAL_MS = 1_000;
const RELIABLE_INPUT_ACK_TIMEOUT_MS = 750;
const INPUT_CONTROL_HELLO_RETRY_MS = 1_000;
const TAKE_CONTROL_RETRY_MS = 750;
const INPUT_CHANNEL_OPEN_TIMEOUT_MS = 5_000;
// A browser fetch can remain pending indefinitely when the local tunnel, worker, or SFU drops
// while a tab is backgrounded. Explicit close uses a bounded wait, while reconnect cleanup
// relies on the API transport timeout so provider mutations remain strictly serialized.
const SESSION_CLEANUP_TIMEOUT_MS = 5_000;
const NEGOTIATION_PHASE_TIMEOUT_MS = 15_000;

const waitForCloudflareViewerPeerConnection = async (
  peer: RTCPeerConnection,
  timeoutMs = NEGOTIATION_PHASE_TIMEOUT_MS
): Promise<void> => {
  if (peer.connectionState === 'connected') return;

  await new Promise<void>((resolve, reject) => {
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timeoutId != null) globalThis.clearTimeout(timeoutId);
      peer.removeEventListener('connectionstatechange', onConnectionStateChange);
    };
    const settle = (error?: Error) => {
      cleanup();
      error ? reject(error) : resolve();
    };
    const onConnectionStateChange = () => {
      if (peer.connectionState === 'connected') {
        settle();
      } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
        settle(new Error(`Cloudflare viewer peer ${peer.connectionState} before input setup`));
      }
    };

    peer.addEventListener('connectionstatechange', onConnectionStateChange);
    timeoutId = globalThis.setTimeout(
      () => settle(new Error('Cloudflare viewer peer did not connect before input setup')),
      timeoutMs
    );
    onConnectionStateChange();
  });
};

const isMissingPublisherTrackError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const normalized = message.toLowerCase();
  const payload =
    error && typeof error === 'object' && 'payload' in error
      ? (error as { payload?: unknown }).payload
      : null;
  const payloadCode =
    payload && typeof payload === 'object' && 'error' in payload
      ? (payload as { error?: unknown }).error
      : '';
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? payloadCode ?? '')
      : String(payloadCode ?? '');
  return (
    code === 'source_track_not_ready' ||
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
  /** Another viewer took control and the host booted this one. Stop the stream. */
  onInputControlRevoked?: (notice: RemoteDesktopInputControlRevoked) => void;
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
  | 'onInputControlRevoked'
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
  private publisherProbePromise: Promise<void> | null = null;
  private lastPublisherProbeAt = 0;
  private lastSlowInputLogAt = 0;
  private canReplyGranted = false;
  private inputChannelMode?: 'per-viewer';
  private inputReplyChannel: RTCDataChannel | null = null;
  private lastControlState: RemoteDesktopInputControlState | null = null;
  private reconnectTimer: number | null = null;
  private reconnectPromise: Promise<void> | null = null;
  private connectPromise: Promise<void> | null = null;
  private inputAttachmentPeer: RTCPeerConnection | null = null;
  private reconnectAttempt = 0;
  private closed = false;
  private inputHeartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  private inputHeartbeatChannel: RTCDataChannel | null = null;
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
    options: {
      delayMs?: number;
      error?: unknown;
      peer?: RTCPeerConnection | null;
      channel?: RTCDataChannel;
      channelRole?: 'input' | 'reply';
    } = {}
  ): void {
    const peer = options.peer === undefined ? this.peer : options.peer;
    const diagnostic = {
      publisherSessionId: this.publisherSessionId,
      inputChannelMode: this.inputChannelMode ?? 'shared',
      inputReplyChannelState: this.inputReplyChannel?.readyState ?? null,
      closedChannelRole: options.channelRole ?? null,
      closedChannelId: options.channel?.id ?? null,
      closedChannelState: options.channel?.readyState ?? null,
      ...createCloudflareRealtimeDisconnectDiagnostic({
        component: 'viewer',
        correlationId: this.options.correlationId,
        reason,
        sessionId: this.sessionId,
        reconnectAttempt: this.reconnectAttempt,
        reconnectDelayMs: options.delayMs,
        peer,
        inputChannel: this.inputChannel,
        error: options.error,
      }),
    };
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
      // A slow native helper must not HTTP-replay keystrokes while the DataChannel
      // is still open. That duplicate path is what made typing and mouse degrade.
      if (pendingPayload && this.inputChannel?.readyState !== 'open') {
        this.emitReliableDeliveryFailure(pendingPayload);
      }
    }, RELIABLE_INPUT_ACK_TIMEOUT_MS);
    timer.unref?.();
    this.pendingReliableInputAckTimers.set(inputDebugId, timer);
  }

  private markReliableInputReceived(inputDebugId: string): void {
    if (!this.pendingReliableInputPayloads.has(inputDebugId)) return;
    const sentAt = this.pendingReliableInputAcks.get(inputDebugId);
    const now = Date.now();
    if (sentAt != null && now - sentAt >= 250 && now - this.lastSlowInputLogAt >= 5_000) {
      this.lastSlowInputLogAt = now;
      const timing = {
        inputDebugId,
        type: this.pendingReliableInputPayloads.get(inputDebugId)?.type,
        receiptRoundTripMs: now - sentAt,
        bufferedAmount: this.inputChannel?.bufferedAmount ?? 0,
      };
      console.warn('[CloudflareRealtimeViewer] Slow input receipt', timing);
      void collectCloudflareRealtimePeerStats(this.peer)
        .then(stats => {
          console.warn('[CloudflareRealtimeViewer] Slow input receipt transport', {
            ...timing,
            stats,
          });
        })
        .catch(() => undefined);
    }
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

  get handoffMediaPriority(): number {
    if (!this.isReusable) {
      return 0;
    }
    return this.remoteStream?.getVideoTracks().some(track => track.readyState === 'live') ? 2 : 1;
  }

  get canParkForEmployeeSwitch(): boolean {
    return this.isReusable && this.peer?.connectionState === 'connected' && this.inputDeliveryReady &&
      this.remoteStream?.getVideoTracks().some(track => track.readyState === 'live') === true;
  }

  replaceEventHandlers(handlers: CloudflareRealtimeViewerEventHandlers): void {
    this.options.onCursor = handlers.onCursor;
    this.options.onDisconnectDiagnostic = handlers.onDisconnectDiagnostic;
    this.options.onInputStateChange = handlers.onInputStateChange;
    this.options.onInputControlState = handlers.onInputControlState;
    this.options.onInputControlRevoked = handlers.onInputControlRevoked;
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
    this.pendingTakeControl = false;
    this.clearTakeControlRetry();
    this.options.onCursor = undefined;
    this.options.onDisconnectDiagnostic = undefined;
    this.options.onInputStateChange = undefined;
    this.options.onInputControlState = undefined;
    this.options.onInputControlRevoked = undefined;
    this.options.onPeer = undefined;
    this.options.onSession = undefined;
    this.options.onStateChange = undefined;
    this.options.onStream = undefined;
  }

  async connect(): Promise<void> {
    requireProviderMediaFanout();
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
      // The old peer is already disposed and the replacement has a distinct SFU
      // session ID. Remote cleanup must not hold new media behind a dead session.
      void this.withTimeout(
        this.options.api.closeSession?.(previousSessionId) ?? Promise.resolve(),
        SESSION_CLEANUP_TIMEOUT_MS,
        'close previous viewer session'
      ).catch(error => {
        console.warn('[CloudflareRealtimeViewer] Previous viewer cleanup failed', {
          previousSessionId,
          error,
        });
      });
    }
    const startedAt = Date.now();
    const reportStartupPhase = (phase: string): void => {
      console.info(`[CloudflareRealtimeViewer] startup ${phase}: ${Date.now() - startedAt}ms`);
    };
    reportStartupPhase('started');
    const sourcePromise = this.resolveSourceAfterSession().then(source => {
      reportStartupPhase('publisher-ready');
      return source;
    });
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
    reportStartupPhase('session-created');
    this.sessionId = session.sessionId;
    this.options.onSession?.(session.sessionId);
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
        reportStartupPhase('video-track');
        this.remoteStream = event.streams[0] ?? new MediaStream([event.track]);
        this.options.onStream?.(this.remoteStream);
      }
    });
    // Cloudflare permits the DataChannel transport to be established once per provider session.
    // Do it while this shared visual peer is still fresh, before video negotiation. Re-establishing
    // SCTP after tracks are attached makes Cloudflare reject the combined SDP as decoding_error.
    const inputTransportPromise = (async (): Promise<boolean> => {
      if (!CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED) return false;
      try {
        await this.withTimeout(
          establishCloudflareDataChannelTransport(this.options.api, peer, session.sessionId, {
            createBootstrapChannel: false,
            providerOffer: true,
          }),
          NEGOTIATION_PHASE_TIMEOUT_MS,
          'establish viewer data transport'
        );
        reportStartupPhase('data-transport-ready');
        return true;
      } catch (error) {
        if (peer === this.peer && !this.closed) {
          console.warn('[CloudflareRealtimeViewer] Continuing without remote input control', {
            correlationId: this.options.correlationId,
            sessionId: session.sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
          this.options.onInputStateChange?.(false);
        }
        return false;
      }
    })();
    // The viewer's SCTP offer/answer does not depend on the publisher identity. Run it
    // while presence discovery is pending, retaining serialized SDP operations on this peer.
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
    this.publisherSessionId = source.publisherSessionId;
    this.inputChannelMode = source.inputChannelMode;
    const inputTransportReady = await inputTransportPromise;
    if (peer !== this.peer || this.closed) return;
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
    reportStartupPhase('video-negotiated');
    this.options.onStateChange?.('connected');
    if (!CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED) this.reconnectAttempt = 0;
    if (CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED && !inputTransportReady) {
      // SCTP cannot be established a second time on this SFU session. Keep the publisher
      // warm and retry with a fresh subscriber instead of leaving a video-only dead end.
      this.reconnectAttempt += 1;
      this.scheduleReconnect(undefined, 'input-never-opened');
    }

    // SCTP must precede video, but attaching the application input channel need
    // not. Finish the video SDP exchange first, then attach input without holding
    // the first frame behind the provider's DataChannel request. Negotiations
    // stay serialized on this peer.
    if (inputTransportReady && peer === this.peer && !this.closed) {
      this.inputAttachmentPeer = peer;
      void this.withTimeout(
        (async () => {
          // Cloudflare rejects /datachannels/new until the viewer's DTLS/ICE peer is connected.
          // Video can already be healthy here, so wait explicitly before attaching input.
          await waitForCloudflareViewerPeerConnection(peer);
          if (peer !== this.peer || this.closed) return;
          await this.establishControlPlane();
        })(),
        NEGOTIATION_PHASE_TIMEOUT_MS,
        'attach viewer input channel'
      )
        .catch(error => {
          if (peer !== this.peer || this.closed) return;
          console.warn('[CloudflareRealtimeViewer] Input attachment failed after video connected', {
            correlationId: this.options.correlationId,
            error: error instanceof Error ? error.message : String(error),
          });
          this.options.onInputStateChange?.(false);
          this.reconnectAttempt += 1;
          this.emitDisconnectDiagnostic('input-never-opened', { peer, error });
          this.scheduleReconnect(undefined, 'input-never-opened');
        })
        .finally(() => {
          if (this.inputAttachmentPeer === peer) this.inputAttachmentPeer = null;
        });
    }

    // Input and video share one Cloudflare peer because SCTP can be established
    // only once per viewer session. Protocol-level hiccups can keep decoded video,
    // but a channel that never opens or closes requires a fresh subscriber session.
    // The persistent device publisher/capture is not replaced.
  }

  private async establishControlPlane(): Promise<void> {
    const peer = this.peer;
    const sessionId = this.sessionId;
    if (!peer || !sessionId || this.closed) {
      throw new Error('Cloudflare Realtime visual session is not connected');
    }
    try {
      const publisherSessionId = this.publisherSessionId;
      if (!publisherSessionId) {
        throw new Error('Cloudflare Realtime publisher source is not ready');
      }
      // New publishers consume one independent input stream per viewer. Replies
      // arrive on the publisher's broadcast channel; no exclusive canReply lease
      // is needed. Retain the old protocol only for publishers not yet upgraded.
      const independentInput = this.inputChannelMode === 'per-viewer';
      // The SFU requires separate requests for publishing and subscribing.
      const publication = independentInput
        ? await this.options.api.addDataChannels({
            sessionId,
            dataChannels: [
              {
                location: 'local',
                dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_VIEWER_INPUT_CHANNEL,
              },
            ],
          })
        : null;
      if (peer !== this.peer || sessionId !== this.sessionId || this.closed) return;
      const subscription = await this.options.api.addDataChannels({
        sessionId,
        dataChannels: [
          {
            location: 'remote',
            sessionId: publisherSessionId,
            dataChannelName: CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
            canReply: !independentInput,
          },
        ],
      });
      const channelResponse = {
        dataChannels: [...(publication?.dataChannels ?? []), ...subscription.dataChannels],
      };
      if (peer !== this.peer || sessionId !== this.sessionId || this.closed) return;
      const input =
        channelResponse.dataChannels.find(
          channel =>
            channel.dataChannelName ===
              (independentInput
                ? CLOUDFLARE_REMOTE_DESKTOP_VIEWER_INPUT_CHANNEL
                : CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL) &&
            (!independentInput || channel.location === 'local')
        ) ?? channelResponse.dataChannels[0];
      if (!input) {
        throw new Error('Cloudflare Realtime did not attach the remote desktop input channel');
      }
      this.canReplyGranted = true;
      const inputChannel = peer.createDataChannel(CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL, {
        negotiated: true,
        id: input.id,
        ordered: true,
      });
      this.inputChannel = inputChannel;
      const reply = independentInput
        ? channelResponse.dataChannels.find(channel => channel.location === 'remote')
        : null;
      if (independentInput && !reply) {
        throw new Error('Cloudflare Realtime did not attach the input acknowledgment channel');
      }
      const replyChannel = reply
        ? peer.createDataChannel(`${CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL}-replies`, {
            negotiated: true,
            id: reply.id,
            ordered: true,
          })
        : inputChannel;
      this.inputReplyChannel = replyChannel;
      replyChannel.addEventListener('message', event => {
        this.handleInputControlMessage(inputChannel, event.data);
      });
      if (replyChannel !== inputChannel) {
        replyChannel.addEventListener('close', () => {
          if (replyChannel === this.inputReplyChannel && !this.closed) {
            void this.restartControlPlane('input-channel-closed', {
              channel: replyChannel,
              channelRole: 'reply',
            });
          }
        });
      }
      inputChannel.addEventListener('close', () => {
        if (inputChannel === this.inputChannel && !this.closed) {
          void this.restartControlPlane('input-channel-closed', {
            channel: inputChannel,
            channelRole: 'input',
          });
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
        if (!this.canReplyGranted) return;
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
      if (peer === this.peer && sessionId === this.sessionId) {
        this.disposeControlPlane();
      }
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
    this.inputHeartbeatChannel = null;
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
    // Ownership snapshots share the reply channel with pong acknowledgements.
    // Keep the outstanding nonce and cadence when another snapshot arrives.
    if (this.inputHeartbeatChannel === channel) return;
    this.clearInputHeartbeat();
    this.inputHeartbeatChannel = channel;
    const tick = () => {
      if (
        this.closed ||
        !this.canReplyGranted ||
        channel !== this.inputChannel ||
        channel.readyState !== 'open'
      ) {
        this.clearInputHeartbeat();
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
      if (!this.pendingInputHeartbeat && channel.bufferedAmount === 0) {
        const heartbeat = {
          type: 'inputPing' as const,
          nonce: `${now.toString(36)}-${++this.inputHeartbeatSequence}`,
          sentAt: now,
        };
        try {
          channel.send(this.stampViewerIdentity(JSON.stringify(heartbeat)));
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
            // The SFU peer can stay connected after a deployment replaces the host.
            // Confirm a new publisher identity before replacing otherwise healthy media.
            if (this.missedHeartbeats >= 2) void this.probePublisherReplacement();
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
      // Video alone does not prove an interactive connection recovered.
      this.reconnectAttempt = 0;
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
    if (message.type === 'inputControlRevoked') {
      const notice = message as RemoteDesktopInputControlRevoked;
      // The input channel is shared by every viewer; only the named session was booted.
      if (!this.sessionId || notice.viewerSessionId !== this.sessionId) {
        return;
      }
      console.info('[CloudflareRealtimeViewer] Booted: another viewer took control', {
        correlationId: this.options.correlationId,
        sessionId: this.sessionId,
        takenByEmail: notice.takenByEmail ?? null,
      });
      this.pendingTakeControl = false;
      this.clearTakeControlRetry();
      this.lastControlState = null;
      const onRevoked = this.options.onInputControlRevoked;
      if (onRevoked) {
        onRevoked(notice);
      } else {
        // A parked viewer has no UI to tell; it must still leave the desktop.
        void this.close();
      }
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
      if (this.canReplyGranted && this.inputControlProtocolEnabled && this.inputChannel) {
        this.startInputHeartbeat(this.inputChannel);
      }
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
    this.flushTakeControl();
    this.scheduleTakeControlRetry();
    if (this.canReplyGranted && this.inputControlProtocolEnabled && this.inputChannel) {
      this.startInputHeartbeat(this.inputChannel);
    }
  }

  nudgeInputHandshake(): void {
    if (this.closed) {
      return;
    }
    const channel = this.inputChannel;
    const peerState = this.peer?.connectionState ?? null;
    console.info('[CloudflareRealtimeViewer] Nudging input handshake', {
      correlationId: this.options.correlationId,
      sessionId: this.sessionId,
      channelState: channel?.readyState ?? null,
      connectionState: peerState,
      protocolEnabled: this.inputControlProtocolEnabled,
      pendingTakeControl: this.pendingTakeControl,
    });
    if (peerState === 'failed') {
      this.scheduleReconnect(0, 'peer-connection-failed');
      return;
    }
    // Takeover retries and foreground nudges can arrive before video/input negotiation
    // finishes. A channel that is absent or still connecting is not a closed channel.
    // Let the bounded negotiation/open timers own recovery and keep takeover queued.
    if (
      channel?.readyState !== 'open' &&
      (this.connectPromise ||
        this.reconnectPromise ||
        (this.peer && this.inputAttachmentPeer === this.peer) ||
        (channel?.readyState === 'connecting' && this.inputChannelOpenTimer != null))
    ) {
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
    this.flushTakeControl();
    if (this.canReplyGranted) {
      this.startInputHeartbeat(channel);
    }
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
    try {
      channel.send(JSON.stringify(packet));
      // SCTP reliably delivers this request once accepted. A delayed ownership snapshot
      // must not replay the old user intent and steal control from a later requester.
      // Only the publisher's state confirms ownership; this flag tracks unsent intent.
      this.pendingTakeControl = false;
      this.clearTakeControlRetry();
    } catch (error) {
      // Under load an SCTP channel can briefly report open while rejecting a send. Keep the
      // request pending so the retry loop can recover the control plane instead of losing the
      // user's takeover click before scheduleTakeControlRetry() is reached.
      console.warn('[CloudflareRealtimeViewer] Take control send failed', {
        correlationId: this.options.correlationId,
        sessionId: this.sessionId,
        channelState: channel.readyState,
        error,
      });
      void this.restartControlPlane('take-control-send-failed');
    }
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
      this.nudgeInputHandshake();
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

  private restartControlPlane(
    reason: string,
    channelContext: { channel?: RTCDataChannel; channelRole?: 'input' | 'reply' } = {}
  ): Promise<void> {
    if (this.controlRestartPromise) {
      return this.controlRestartPromise;
    }
    this.controlRestartPromise = (async () => {
      this.clearInputHeartbeat();
      this.emitDisconnectDiagnostic(reason, { peer: this.peer, ...channelContext });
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

  private probePublisherReplacement(): Promise<void> {
    if (this.publisherProbePromise) return this.publisherProbePromise;
    const publisherSessionId = this.publisherSessionId;
    const peer = this.peer;
    if (
      this.closed ||
      !publisherSessionId ||
      !peer ||
      Date.now() - this.lastPublisherProbeAt < 10_000
    )
      return Promise.resolve();
    this.lastPublisherProbeAt = Date.now();
    this.publisherProbePromise = this.withTimeout(
      this.options.getSource(),
      NEGOTIATION_PHASE_TIMEOUT_MS,
      'probe publisher replacement'
    )
      .then(source => {
        if (this.closed || peer !== this.peer || publisherSessionId !== this.publisherSessionId)
          return;
        if (source.publisherSessionId !== publisherSessionId) {
          this.emitDisconnectDiagnostic('publisher-replaced', { peer });
          this.scheduleReconnect(0, 'publisher-replaced');
        }
      })
      .catch(() => {
        // Registration can be unavailable during rollout. Heartbeats keep probing
        // until it recovers; a transient HTTP failure is not proof of dead media.
      })
      .finally(() => {
        this.publisherProbePromise = null;
      });
    return this.publisherProbePromise;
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
    const inputChannel = this.inputChannel;
    const replyChannel = this.inputReplyChannel;
    this.inputChannel = null;
    this.inputReplyChannel = null;
    inputChannel?.close();
    if (replyChannel !== inputChannel) replyChannel?.close();
  }

  async close(requireAcknowledgement = false): Promise<void> {
    this.closed = true;
    this.clearTakeControlRetry();
    this.reconnectAttempt = 0;
    if (this.reconnectTimer != null) {
      globalThis.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const sessionId = this.sessionId;
    this.disposePeer();
    this.reliableDeliveryFailureHandlers.clear();
    if (sessionId) {
      await this.withTimeout(
        this.options.api.closeSession?.(sessionId) ?? Promise.resolve(),
        SESSION_CLEANUP_TIMEOUT_MS,
        'close viewer session'
      )
        .then(() => {
          this.sessionId = null;
        })
        .catch(error => {
          if (requireAcknowledgement) throw error;
          console.warn('[CloudflareRealtimeViewer] Viewer cleanup timed out during close', {
            sessionId,
            error,
          });
        });
    }
    this.options.onStateChange?.('closed');
  }
}
