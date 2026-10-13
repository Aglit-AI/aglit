import { DIRECT_WEBRTC_REQUIRED, isProviderMediaFanoutEnabled } from '../shared/remote-media-transport-policy';
import {
  attachPersistentCloudflareRealtimeViewerInput,
  bootstrapPersistentCloudflareRealtimePublisher,
  collectPersistentCloudflareRealtimeMediaStats,
  detachPersistentCloudflareRealtimeViewerInput,
  hasPersistentCloudflareRealtimeViewerInput,
  listLivePersistentCloudflareRealtimeViewerInputs,
  listPersistentCloudflareRealtimeViewerInputs,
  prunePersistentCloudflareRealtimeViewerInputs,
  replacePersistentCloudflareRealtimeCapture,
  stopPersistentCloudflareRealtimePublisher,
} from '../src/components/chat/live-stream/persistentCloudflareRealtimePublisher';
import {
  CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED,
  CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
} from '../src/components/chat/live-stream/cloudflareRealtimeProtocol';
import { buildRemoteDesktopDisplayMediaOptions } from '../src/components/chat/live-stream/remoteDesktopMediaProfile';
import type { PersistentDesktopPublisherBridge } from './persistent-desktop-publisher-contract';
import {
  capturePersistentDesktopWithRetry,
  hasLivePersistentDesktopCapture,
  replacePersistentDesktopCapture,
} from './persistent-desktop-publisher-capture';
import type { PersistentDesktopPublisherOrchestration } from './persistent-desktop-publisher-lifecycle';
import {
  isPersistentPublisherScopeExpired,
  selectPersistentPublisherViewersToKeep,
} from './persistent-desktop-publisher-viewers';

declare global {
  interface Window {
    persistentDesktopPublisher: PersistentDesktopPublisherBridge;
  }
}

let active: PersistentDesktopPublisherOrchestration | null = null;
let capture: MediaStream | null = null;
let pollTimer: number | null = null;
let pollInFlight = false;
let heartbeatTimer: number | null = null;
let publisherSessionId: string | null = null;
let operationTail = Promise.resolve();
const orchestrationScopes = new Map<string, PersistentDesktopPublisherOrchestration>();
const attachedViewers = new Set<string>();
const pendingExactViewers = new Map<string, PersistentDesktopPublisherOrchestration>();
const attachedViewerScopes = new Map<string, PersistentDesktopPublisherOrchestration>();
const requestedViewers = new Map<string, PersistentDesktopPublisherOrchestration>();
const exactViewerWaits = new Map<string, Promise<void>>();
const orchestrationScopeSeenAt = new Map<string, number>();
const discoveryLogState = new Map<string, { signature: string; loggedAt: number }>();
// ScreenCaptureKit source discovery can take 15–20 seconds on a cold or busy
// managed macOS VM. Do not abort a healthy first capture and trigger a retry
// loop just before the native picker resolves.
const CAPTURE_START_TIMEOUT_MS = 40_000;
const CAPTURE_START_RETRY_DELAY_MS = 250;
// The worker keeps each provider-session retry short, while this outer loop is long enough to
// replace several stale publisher peers without racing the viewer's control-session lifetime.
const EXACT_VIEWER_INPUT_READY_TIMEOUT_MS = 45_000;
const EXACT_VIEWER_INPUT_RETRY_DELAY_MS = 500;
const ORCHESTRATION_POLL_INTERVAL_MS = 5_000;
const ORCHESTRATION_SCOPE_TTL_MS = 2 * 60_000;
const EXACT_VIEWER_STATUS_INTERVAL_MS = 5_000;

const publisherSourceKey = (value: PersistentDesktopPublisherOrchestration): string =>
  [value.deviceId, value.streamId].join('\u001f');
const orchestrationScopeKey = (value: PersistentDesktopPublisherOrchestration): string =>
  [value.deviceId, value.sessionId, value.agentId, value.streamId].join(
    '\u001f'
  );
const captureKey = (value: PersistentDesktopPublisherOrchestration): string =>
  [value.streamId, value.streamType, value.displayId, value.appId, value.windowId].join('\u001f');

const rememberRequestedViewer = (request: PersistentDesktopPublisherOrchestration): void => {
  if (!request.viewerSessionId) return;
  requestedViewers.set(request.viewerSessionId, request);
};

const forgetRequestedViewer = (viewerSessionId: string): void => {
  detachPersistentCloudflareRealtimeViewerInput(viewerSessionId);
  requestedViewers.delete(viewerSessionId);
  pendingExactViewers.delete(viewerSessionId);
  attachedViewers.delete(viewerSessionId);
  attachedViewerScopes.delete(viewerSessionId);
  exactViewerWaits.delete(viewerSessionId);
};

const logPublisherEvent = (
  event: string,
  details: Record<string, string | number | boolean | null | undefined> = {}
) => {
  console.info(
    '[PersistentDesktopPublisher]',
    event,
    JSON.stringify({ ...details, timestamp: new Date().toISOString() })
  );
};

const publisherScopeDetails = (request: PersistentDesktopPublisherOrchestration) => ({
  agentId: request.agentId,
  deviceId: request.deviceId,
  publisherSessionId,
  scopeKey: publisherSourceKey(request),
  sessionId: request.sessionId,
  streamId: request.streamId,
});

const stopHeartbeat = (reason: string) => {
  discoveryLogState.clear();
  if (heartbeatTimer != null) {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (active) {
    logPublisherEvent('publisher-unregister', {
      ...publisherScopeDetails(active),
      reason,
    });
  }
  publisherSessionId = null;
};

const startHeartbeat = (
  request: PersistentDesktopPublisherOrchestration,
  nextPublisherSessionId: string
) => {
  if (heartbeatTimer != null) window.clearInterval(heartbeatTimer);
  publisherSessionId = nextPublisherSessionId;
  let sampleInFlight = false;
  const emit = async () => {
    if (sampleInFlight) return;
    sampleInFlight = true;
    try {
      const media = await collectPersistentCloudflareRealtimeMediaStats();
      if (publisherSessionId !== nextPublisherSessionId) return;
      logPublisherEvent('publisher-media-sample', {
        ...publisherScopeDetails(request),
        ...media,
        attachedViewers: attachedViewers.size,
        sourceScopes: orchestrationScopes.size,
      });
    } catch (error) {
      if (publisherSessionId !== nextPublisherSessionId) return;
      logPublisherEvent('publisher-media-sample-failed', {
        ...publisherScopeDetails(request),
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      sampleInFlight = false;
    }
  };
  emit();
  // This is diagnostic logging only. Five-second heartbeats generated thousands
  // of synchronous log writes on busy managed devices and contributed to proxy
  // starvation without providing additional liveness information.
  heartbeatTimer = window.setInterval(emit, 60_000);
};

const publishCurrentCapture = async (
  request: PersistentDesktopPublisherOrchestration
): Promise<void> => {
  if (!capture) {
    throw new Error('Persistent publisher has no capture to publish');
  }
  const identity = await window.persistentDesktopPublisher.getManagedDeviceIdentity();
  logPublisherEvent('publisher-bootstrap-started', {
    ...publisherScopeDetails(request),
    sessionId: request.sessionId,
    streamId: request.streamId,
    streamType: request.streamType,
  });
  const ready = await bootstrapPersistentCloudflareRealtimePublisher({
    capture: async () => capture!,
    launch: {
      managedDeviceIdentity: {
        deviceId: request.deviceId,
        keyFingerprint: identity.keyFingerprint,
      },
      scope: request,
    },
    managedDeviceTransport: requestPayload =>
      window.persistentDesktopPublisher.invokeManagedDevice(requestPayload),
    onInput: (packet, viewerSessionId) => {
      const packetTarget = packet.target as {
        chatSessionId?: unknown;
        streamId?: unknown;
        streamType?: unknown;
      };
      const viewerScope = attachedViewerScopes.get(viewerSessionId);
      if (
        !viewerScope ||
        viewerScope.sessionId !== packetTarget.chatSessionId ||
        viewerScope.streamId !== packetTarget.streamId ||
        viewerScope.streamType !== packetTarget.streamType
      ) {
        throw new Error('Desktop input does not match the attached viewer scope');
      }
      return window.persistentDesktopPublisher.dispatchInput(viewerScope, packet);
    },
    onDisconnectDiagnostic: diagnostic => {
      const currentRequest = active ?? request;
      logPublisherEvent('disconnect-diagnostic', {
        ...publisherScopeDetails(currentRequest),
        reason: diagnostic.reason,
        reconnectAttempt: diagnostic.reconnectAttempt,
      });
    },
    onPublished: source => {
      const currentRequest = active ?? request;
      startHeartbeat(currentRequest, source.publisherSessionId);
      window.persistentDesktopPublisher.reportStatus({
        state:
          currentRequest.viewerSessionId &&
          !hasPersistentCloudflareRealtimeViewerInput(currentRequest.viewerSessionId)
            ? 'publishing'
            : 'ready',
        publisherSessionId: source.publisherSessionId,
        sessionId: currentRequest.sessionId,
        viewerSessionId: currentRequest.viewerSessionId,
        message:
          currentRequest.viewerSessionId &&
          !hasPersistentCloudflareRealtimeViewerInput(currentRequest.viewerSessionId)
            ? `Waiting for exact viewer input ${currentRequest.viewerSessionId}`
            : undefined,
      });
      logPublisherEvent('publisher-ready', {
        ...publisherScopeDetails(currentRequest),
        publisherSessionId: source.publisherSessionId,
        sessionId: currentRequest.sessionId,
      });
    },
    onStateChange: state => {
      const currentRequest = active ?? request;
      logPublisherEvent('publisher-state', { ...publisherScopeDetails(currentRequest), state });
      if (state === 'connected') {
        return;
      }
      if (state === 'reconnecting') {
        stopHeartbeat('publisher-reconnecting');
      }
      window.persistentDesktopPublisher.reportStatus({
        state: state === 'reconnecting' || state === 'closed' ? state : 'publishing',
        sessionId: currentRequest.sessionId,
      });
    },
  });
  if (!ready.publisherSessionId || publisherSessionId !== ready.publisherSessionId) {
    throw new Error('Persistent publisher bootstrap completed without publishing its session');
  }
};

const captureTargetOnce = async (request: PersistentDesktopPublisherOrchestration) => {
  await window.persistentDesktopPublisher.prepareCapture(request);
  const capturePromise = navigator.mediaDevices.getDisplayMedia(
    buildRemoteDesktopDisplayMediaOptions()
  );
  let timeoutId: number | null = null;
  try {
    return await Promise.race([
      capturePromise,
      new Promise<never>((_, reject) => {
        timeoutId = window.setTimeout(
          () => reject(new Error('Persistent desktop capture timed out before publishing')),
          CAPTURE_START_TIMEOUT_MS
        );
      }),
    ]);
  } catch (error) {
    // A browser capture request can settle after our retry timeout. Stop that
    // late stream so an abandoned attempt cannot keep capture resources alive.
    void capturePromise
      .then(lateCapture => lateCapture.getTracks().forEach(track => track.stop()))
      .catch(() => undefined);
    throw error;
  } finally {
    if (timeoutId != null) window.clearTimeout(timeoutId);
  }
};

const captureTarget = (request: PersistentDesktopPublisherOrchestration) =>
  capturePersistentDesktopWithRetry(() => captureTargetOnce(request), {
    delayMs: CAPTURE_START_RETRY_DELAY_MS,
    onRetry: error =>
      logPublisherEvent('capture-start-retry', {
        ...publisherScopeDetails(request),
        message: error instanceof Error ? error.message : String(error),
      }),
  });

const runExactViewerInputWait = async (
  request: PersistentDesktopPublisherOrchestration
): Promise<void> => {
  const viewerSessionId = request.viewerSessionId;
  if (!viewerSessionId || hasPersistentCloudflareRealtimeViewerInput(viewerSessionId)) {
    return;
  }
  pendingExactViewers.set(viewerSessionId, request);
  rememberRequestedViewer(request);
  const deadline = Date.now() + EXACT_VIEWER_INPUT_READY_TIMEOUT_MS;
  let lastError: unknown = null;
  let retryDelayMs = EXACT_VIEWER_INPUT_RETRY_DELAY_MS;
  let lastStatusAt = 0;
  do {
    if (requestedViewers.get(viewerSessionId) !== request) {
      pendingExactViewers.delete(viewerSessionId);
      return;
    }
    try {
      // The scoped orchestration request already supplies the exact viewer session. Attach it
      // directly: discovery is a reconciliation path and may be slow or temporarily unavailable,
      // while the publisher-side addDataChannels response is the source of truth for the SCTP id
      // on this peer connection. Blocking here on discovery leaves video connected but input dead.
      await attachPersistentCloudflareRealtimeViewerInput(viewerSessionId);
      if (requestedViewers.get(viewerSessionId) !== request) {
        pendingExactViewers.delete(viewerSessionId);
        return;
      }
      pendingExactViewers.delete(viewerSessionId);
      attachedViewers.add(viewerSessionId);
      attachedViewerScopes.set(viewerSessionId, request);
      logPublisherEvent('viewer-input-attached-exact', {
        viewerSessionId,
        attachedViewers: attachedViewers.size,
      });
      return;
    } catch (error) {
      if (requestedViewers.get(viewerSessionId) !== request) {
        pendingExactViewers.delete(viewerSessionId);
        return;
      }
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (Date.now() - lastStatusAt >= EXACT_VIEWER_STATUS_INTERVAL_MS) {
        lastStatusAt = Date.now();
        window.persistentDesktopPublisher.reportStatus({
          state: 'publishing',
          publisherSessionId: publisherSessionId ?? undefined,
          sessionId: request.sessionId,
          viewerSessionId,
          message: `Waiting for exact viewer input ${viewerSessionId}: ${message}`,
        });
        logPublisherEvent('viewer-input-attach-pending', {
          viewerSessionId,
          message,
          action: 'retry-input-attach',
          publisherSessionId,
        });
      }
      if (Date.now() >= deadline) {
        break;
      }
      // Input attachment is a control-plane concern. Rotating the shared publisher here
      // invalidates the source session already discovered by every video viewer and turns a
      // recoverable DataChannel failure into a black-screen reconnect storm. Keep the media
      // publisher stable and retry input independently until this viewer's bounded deadline.
      await new Promise<void>(resolve => window.setTimeout(resolve, retryDelayMs));
      retryDelayMs = Math.min(4_000, retryDelayMs * 2);
    }
  } while (Date.now() < deadline);
  throw new Error(
    `Exact viewer input ${viewerSessionId} did not become ready: ${
      lastError instanceof Error ? lastError.message : String(lastError ?? 'unknown error')
    }`
  );
};

const waitForExactViewerInput = (
  request: PersistentDesktopPublisherOrchestration
): Promise<void> => {
  const viewerSessionId = request.viewerSessionId;
  if (!viewerSessionId) return Promise.resolve();
  const existing = exactViewerWaits.get(viewerSessionId);
  if (existing) return existing;
  const wait = runExactViewerInputWait(request)
    .catch(error => {
      // A viewer that has disappeared can remain in provider discovery history after its
      // publication is no longer attachable. Retrying another full bounded window from every
      // reconciliation poll creates a permanent control-plane request loop. Retire only this
      // exact request after its bounded attempt; a live viewer can explicitly orchestrate again.
      if (
        requestedViewers.get(viewerSessionId) === request &&
        !hasPersistentCloudflareRealtimeViewerInput(viewerSessionId)
      ) {
        forgetRequestedViewer(viewerSessionId);
        logPublisherEvent('viewer-input-attach-exhausted', {
          viewerSessionId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    })
    .finally(() => {
      if (exactViewerWaits.get(viewerSessionId) === wait) {
        exactViewerWaits.delete(viewerSessionId);
        pendingExactViewers.delete(viewerSessionId);
      }
    });
  exactViewerWaits.set(viewerSessionId, wait);
  return wait;
};

const pollOrchestration = async () => {
  pollTimer = null;
  if (pollInFlight) return;
  if (!CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED) return;
  if (orchestrationScopes.size === 0 && requestedViewers.size === 0) return;
  pollInFlight = true;
  try {
    if (active && publisherSessionId && !hasLivePersistentDesktopCapture(capture)) {
      // Reuse the existing source and viewer peers, but never reuse an ended capture.
      // Serialize with scope changes/suspension and recheck state when the operation runs.
      await (operationTail = operationTail
        .catch(() => undefined)
        .then(async () => {
          if (!active || !publisherSessionId || hasLivePersistentDesktopCapture(capture)) return;
          const request = active;
          capture = await replacePersistentDesktopCapture(
            capture,
            () => captureTarget(request),
            replacePersistentCloudflareRealtimeCapture
          );
          logPublisherEvent('capture-recovered', publisherScopeDetails(request));
        }));
    }
    const discoveredViewerSessionIds = new Set<string>();
    const liveInputViewerSessionIds = listLivePersistentCloudflareRealtimeViewerInputs();
    const attachedInputViewerSessionIdSet = new Set(listPersistentCloudflareRealtimeViewerInputs());
    const scopeExpiry = Date.now() - ORCHESTRATION_SCOPE_TTL_MS;
    for (const scopeKey of [...orchestrationScopes.keys()]) {
      if (
        isPersistentPublisherScopeExpired(
          orchestrationScopeSeenAt.get(scopeKey),
          scopeExpiry,
          liveInputViewerSessionIds.length
        )
      ) {
        const stillRequested = [...requestedViewers.values()].some(
          request => orchestrationScopeKey(request) === scopeKey
        );
        if (stillRequested) continue;
        orchestrationScopes.delete(scopeKey);
        orchestrationScopeSeenAt.delete(scopeKey);
      }
    }
    for (const viewerSessionId of [...attachedViewers]) {
      // Reconcile attachment identity separately from readiness. A newly negotiated channel can
      // remain `connecting` across a discovery tick; treating that as a detach causes every
      // unchanged viewer to oscillate through the retry path every five seconds.
      if (attachedInputViewerSessionIdSet.has(viewerSessionId)) continue;
      attachedViewers.delete(viewerSessionId);
      const viewerScope =
        attachedViewerScopes.get(viewerSessionId) ?? requestedViewers.get(viewerSessionId);
      attachedViewerScopes.delete(viewerSessionId);
      if (viewerScope) {
        pendingExactViewers.set(viewerSessionId, viewerScope);
        void waitForExactViewerInput(viewerScope).catch(() => undefined);
      }
      logPublisherEvent('viewer-input-detached', { viewerSessionId });
    }
    const requestsByScope = new Map<string, PersistentDesktopPublisherOrchestration[]>();
    for (const request of requestedViewers.values()) {
      const scopeKey = orchestrationScopeKey(request);
      const requests = requestsByScope.get(scopeKey) ?? [];
      requests.push(request);
      requestsByScope.set(scopeKey, requests);
    }
    for (const scopeKey of discoveryLogState.keys()) {
      if (!requestsByScope.has(scopeKey)) discoveryLogState.delete(scopeKey);
    }
    for (const requests of requestsByScope.values()) {
      const request = requests[0];
      if (!request) continue;
      const requestedIds = new Set(
        requests
          .map(candidate => candidate.viewerSessionId)
          .filter((viewerSessionId): viewerSessionId is string => Boolean(viewerSessionId))
      );
      const state = await window.persistentDesktopPublisher.discoverOrchestration(request);
      const discoveryDetails = {
        publisherSessionId,
        agentId: request.agentId,
        deviceId: request.deviceId,
        sessionId: request.sessionId,
        streamId: request.streamId,
        scopeKey: orchestrationScopeKey(request),
        sourceScopeKey: publisherSourceKey(request),
        sessions: state.sessions.length,
        attachedViewers: attachedViewers.size,
        requestedViewers: requestedIds.size,
      };
      const signature = JSON.stringify(discoveryDetails);
      const previousLog = discoveryLogState.get(discoveryDetails.scopeKey);
      const now = performance.now();
      // Polling still reconciles input every five seconds. Only identical diagnostic
      // summaries are coalesced; changes and individual attach/detach events remain visible.
      if (
        !previousLog ||
        previousLog.signature !== signature ||
        now - previousLog.loggedAt >= 60_000
      ) {
        discoveryLogState.set(discoveryDetails.scopeKey, { signature, loggedAt: now });
        logPublisherEvent('source-discovery', discoveryDetails);
      }
      for (const session of state.sessions) {
        // Only attach viewers this publisher was asked to serve. Historical sessions from the
        // same device/stream can outlive a tab; mutating the shared peer for each leftover
        // record caused reconnect storms. Concurrent requested viewers must all stay attached.
        if (session.participantRole !== 'viewer' || !requestedIds.has(session.sessionId)) {
          continue;
        }
        discoveredViewerSessionIds.add(session.sessionId);
        const inputDescriptor = session.dataChannels?.find(
          channel =>
            channel.location === 'local' &&
            channel.dataChannelName === CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL
        );
        if (typeof inputDescriptor?.id !== 'number' || attachedViewers.has(session.sessionId))
          continue;
        try {
          await attachPersistentCloudflareRealtimeViewerInput(
            session.sessionId,
            inputDescriptor.id
          );
        } catch (error) {
          logPublisherEvent('viewer-input-attach-pending', {
            viewerSessionId: session.sessionId,
            message: error instanceof Error ? error.message : String(error),
            action: 'retry-input-attach',
            publisherSessionId,
          });
          const viewerRequest = requestedViewers.get(session.sessionId) ?? request;
          pendingExactViewers.set(session.sessionId, viewerRequest);
          void waitForExactViewerInput(viewerRequest).catch(() => undefined);
          continue;
        }
        attachedViewers.add(session.sessionId);
        attachedViewerScopes.set(
          session.sessionId,
          requestedViewers.get(session.sessionId) ?? request
        );
        logPublisherEvent('viewer-input-attached', {
          ...publisherScopeDetails(request),
          sessionId: request.sessionId,
          viewerSessionId: session.sessionId,
        });
      }
    }
    const viewersToKeep = selectPersistentPublisherViewersToKeep({
      requestedViewerSessionIds: requestedViewers.keys(),
      discoveredViewerSessionIds,
      // Discovery awaits network I/O. Re-read channel state here so a viewer
      // attached during that await cannot be pruned using the earlier snapshot.
      openInputViewerSessionIds: listLivePersistentCloudflareRealtimeViewerInputs(),
      attachedInputViewerSessionIds: listPersistentCloudflareRealtimeViewerInputs(),
      pendingViewerSessionIds: [...pendingExactViewers.keys(), ...exactViewerWaits.keys()],
    });
    const expiredViewerSessionIds = prunePersistentCloudflareRealtimeViewerInputs(viewersToKeep);
    for (const viewerSessionId of expiredViewerSessionIds) {
      // A stale discovery record must not immediately reattach an expired viewer.
      // A reconnect supplies a fresh orchestration request through the existing lifecycle.
      viewersToKeep.delete(viewerSessionId);
      forgetRequestedViewer(viewerSessionId);
      logPublisherEvent('viewer-input-heartbeat-expired', { viewerSessionId });
    }
    for (const viewerSessionId of [...attachedViewers]) {
      if (viewersToKeep.has(viewerSessionId)) continue;
      forgetRequestedViewer(viewerSessionId);
      logPublisherEvent('viewer-input-pruned', { viewerSessionId });
    }
    for (const viewerSessionId of [...requestedViewers.keys()]) {
      if (viewersToKeep.has(viewerSessionId)) continue;
      forgetRequestedViewer(viewerSessionId);
      logPublisherEvent('viewer-input-forgotten', { viewerSessionId });
    }
    for (const [viewerSessionId, request] of requestedViewers) {
      if (hasPersistentCloudflareRealtimeViewerInput(viewerSessionId)) continue;
      void waitForExactViewerInput(request).catch(() => undefined);
    }
  } catch (error) {
    console.warn('[PersistentDesktopPublisher] orchestration poll failed', error);
  } finally {
    pollInFlight = false;
    if (active && orchestrationScopes.size === 0 && requestedViewers.size === 0) {
      // Expired viewers used to stop reconciliation while leaving native capture
      // and encoding alive indefinitely. Release media, retaining the bridge process.
      operationTail = operationTail
        .catch(() => undefined)
        .then(async () => {
          // A new request may have arrived while the previous operation was finishing.
          if (
            !active ||
            orchestrationScopes.size ||
            requestedViewers.size ||
            pendingExactViewers.size ||
            exactViewerWaits.size ||
            listLivePersistentCloudflareRealtimeViewerInputs().length
          )
            return;
          stopHeartbeat('idle');
          try {
            await stopPersistentCloudflareRealtimePublisher();
          } catch (error) {
            logPublisherEvent('publisher-cleanup-failed', {
              message: error instanceof Error ? error.message : String(error),
            });
          } finally {
            capture?.getTracks().forEach(track => track.stop());
            capture = null;
            active = null;
            publisherSessionId = null;
            attachedViewers.clear();
            attachedViewerScopes.clear();
            // Failed remote cleanup cannot retain readiness for closed local media.
            window.persistentDesktopPublisher.reportStatus({ state: 'closed' });
          }
        });
    }
    if (
      CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED &&
      active != null &&
      (orchestrationScopes.size > 0 || requestedViewers.size > 0)
    ) {
      pollTimer = window.setTimeout(pollOrchestration, ORCHESTRATION_POLL_INTERVAL_MS);
    }
  }
};

const applyOrchestration = async (request: PersistentDesktopPublisherOrchestration) => {
  rememberRequestedViewer(request);
  orchestrationScopeSeenAt.set(orchestrationScopeKey(request), Date.now());
  if (request.viewerSessionId && !attachedViewers.has(request.viewerSessionId)) {
    pendingExactViewers.set(request.viewerSessionId, request);
  } else if (request.viewerSessionId) {
    attachedViewerScopes.set(request.viewerSessionId, request);
  }
  // A matching scope is reusable only after the publisher actually registered.
  // Failed or hung bootstrap attempts set `active` before publishing; treating
  // that state as live permanently wedged every same-scope retry.
  if (active && publisherSessionId && publisherSourceKey(active) === publisherSourceKey(request)) {
    orchestrationScopes.set(orchestrationScopeKey(request), request);
    if (captureKey(active) !== captureKey(request) || !hasLivePersistentDesktopCapture(capture)) {
      capture = await replacePersistentDesktopCapture(
        capture,
        () => captureTarget(request),
        replacePersistentCloudflareRealtimeCapture
      );
      logPublisherEvent('capture-replaced', {
        sessionId: request.sessionId,
        streamId: request.streamId,
        streamType: request.streamType,
      });
    }
    active = request;
    logPublisherEvent('orchestration-scope-updated', {
      sessionId: request.sessionId,
      sourceScopes: orchestrationScopes.size,
    });
    if (pollTimer == null) void pollOrchestration();
    return;
  }
  if (pollTimer != null) window.clearTimeout(pollTimer);
  stopHeartbeat('publisher-source-changed');
  await stopPersistentCloudflareRealtimePublisher();
  capture?.getTracks().forEach(track => track.stop());
  orchestrationScopes.clear();
  orchestrationScopeSeenAt.clear();
  attachedViewers.clear();
  attachedViewerScopes.clear();
  pendingExactViewers.clear();
  requestedViewers.clear();
  exactViewerWaits.clear();
  rememberRequestedViewer(request);
  if (request.viewerSessionId) pendingExactViewers.set(request.viewerSessionId, request);
  active = request;
  const nextScopeKey = orchestrationScopeKey(request);
  orchestrationScopes.set(nextScopeKey, request);
  // The source-reset path clears both maps above. Restore the matching freshness entry with the
  // scope itself; otherwise the first five-second reconciliation poll reads a zero timestamp,
  // expires this brand-new scope, and tears down the publisher as idle before a viewer can attach.
  orchestrationScopeSeenAt.set(nextScopeKey, Date.now());
  capture = await captureTarget(request);
  await publishCurrentCapture(request);
  void pollOrchestration();
};

window.persistentDesktopPublisher.onOrchestrate(request => {
  if (!isProviderMediaFanoutEnabled()) {
    window.persistentDesktopPublisher.reportStatus({state: 'failed', sessionId: request.sessionId, viewerSessionId: request.viewerSessionId, message: DIRECT_WEBRTC_REQUIRED});
    return;
  }
  rememberRequestedViewer(request);
  const publisherReady = (operationTail = operationTail
    .catch(() => undefined)
    .then(() => applyOrchestration(request)));
  // Capture bootstrap/replacement stays serialized, but viewer channels attach
  // independently. A second account on the same desktop stream must not detach
  // the first viewer's mouse, and a stale chat must not block another chat.
  void publisherReady
    .then(() => waitForExactViewerInput(request))
    .then(() => {
      if (
        request.viewerSessionId &&
        requestedViewers.get(request.viewerSessionId) !== request &&
        !hasPersistentCloudflareRealtimeViewerInput(request.viewerSessionId)
      ) {
        return;
      }
      window.persistentDesktopPublisher.reportStatus({
        state: 'ready',
        publisherSessionId: publisherSessionId ?? undefined,
        sessionId: request.sessionId,
        viewerSessionId: request.viewerSessionId,
      });
    })
    .catch(error => {
      window.persistentDesktopPublisher.reportStatus({
        state: 'failed',
        sessionId: request.sessionId,
        viewerSessionId: request.viewerSessionId,
        message: error instanceof Error ? error.message : String(error),
      });
    });
});
window.persistentDesktopPublisher.onSuspend(() => {
  operationTail = operationTail
    .catch(() => undefined)
    .then(async () => {
      if (pollTimer != null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
      stopHeartbeat('managed-promotion');
      await stopPersistentCloudflareRealtimePublisher();
      capture?.getTracks().forEach(track => track.stop());
      capture = null;
      active = null;
      orchestrationScopes.clear();
      orchestrationScopeSeenAt.clear();
      attachedViewers.clear();
      attachedViewerScopes.clear();
      pendingExactViewers.clear();
      requestedViewers.clear();
      exactViewerWaits.clear();
      window.persistentDesktopPublisher.reportStatus({ state: 'booted' });
    });
});
window.persistentDesktopPublisher.reportStatus({ state: 'booted' });
