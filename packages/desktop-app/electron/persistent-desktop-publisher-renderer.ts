import {
  attachPersistentCloudflareRealtimeViewerInput,
  bootstrapPersistentCloudflareRealtimePublisher,
  hasPersistentCloudflareRealtimeViewerInput,
  replacePersistentCloudflareRealtimeCapture,
  stopPersistentCloudflareRealtimePublisher,
} from '../src/components/chat/live-stream/persistentCloudflareRealtimePublisher';
import {
  CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED,
  CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL,
} from '../src/components/chat/live-stream/cloudflareRealtimeProtocol';
import type { PersistentDesktopPublisherBridge } from './persistent-desktop-publisher-contract';
import type { PersistentDesktopPublisherOrchestration } from './persistent-desktop-publisher-lifecycle';

declare global {
  interface Window {
    persistentDesktopPublisher: PersistentDesktopPublisherBridge;
  }
}

let active: PersistentDesktopPublisherOrchestration | null = null;
let capture: MediaStream | null = null;
let pollTimer: number | null = null;
let heartbeatTimer: number | null = null;
let publisherSessionId: string | null = null;
let operationTail = Promise.resolve();
const orchestrationScopes = new Map<string, PersistentDesktopPublisherOrchestration>();
const attachedViewers = new Set<string>();
const pendingExactViewers = new Map<string, PersistentDesktopPublisherOrchestration>();
const attachedViewerScopes = new Map<string, PersistentDesktopPublisherOrchestration>();
const latestExactViewerByScope = new Map<string, string>();
// ScreenCaptureKit source discovery can take 15–20 seconds on a cold or busy
// managed macOS VM. Do not abort a healthy first capture and trigger a retry
// loop just before the native picker resolves.
const CAPTURE_START_TIMEOUT_MS = 40_000;
const EXACT_VIEWER_INPUT_READY_TIMEOUT_MS = 20_000;
const EXACT_VIEWER_INPUT_RETRY_DELAY_MS = 500;

const publisherSourceKey = (value: PersistentDesktopPublisherOrchestration): string =>
  [value.deviceId, value.streamId].join('\u001f');
const orchestrationScopeKey = (value: PersistentDesktopPublisherOrchestration): string =>
  [value.deviceId, value.workspaceId, value.sessionId, value.agentId, value.streamId].join(
    '\u001f'
  );
const captureKey = (value: PersistentDesktopPublisherOrchestration): string =>
  [value.streamId, value.streamType, value.displayId, value.appId, value.windowId].join('\u001f');

class SupersededExactViewerInputError extends Error {}

const isLatestExactViewerRequest = (request: PersistentDesktopPublisherOrchestration): boolean =>
  !request.viewerSessionId ||
  latestExactViewerByScope.get(orchestrationScopeKey(request)) === request.viewerSessionId;

const logPublisherEvent = (
  event: string,
  details: Record<string, string | number | boolean | null | undefined> = {}
) => {
  console.info('[PersistentDesktopPublisher]', event, {
    ...details,
    timestamp: new Date().toISOString(),
  });
};

const publisherScopeDetails = (request: PersistentDesktopPublisherOrchestration) => ({
  agentId: request.agentId,
  deviceId: request.deviceId,
  publisherSessionId,
  scopeKey: publisherSourceKey(request),
  sessionId: request.sessionId,
  streamId: request.streamId,
  workspaceId: request.workspaceId,
});

const stopHeartbeat = (reason: string) => {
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
  const emit = () =>
    logPublisherEvent('publisher-heartbeat', {
      ...publisherScopeDetails(request),
      attachedViewers: attachedViewers.size,
      sourceScopes: orchestrationScopes.size,
    });
  emit();
  heartbeatTimer = window.setInterval(emit, 5_000);
};

const captureTarget = async (request: PersistentDesktopPublisherOrchestration) => {
  await window.persistentDesktopPublisher.prepareCapture(request);
  const capturePromise = navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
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

const waitForExactViewerInput = async (
  request: PersistentDesktopPublisherOrchestration
): Promise<void> => {
  const viewerSessionId = request.viewerSessionId;
  if (!viewerSessionId || hasPersistentCloudflareRealtimeViewerInput(viewerSessionId)) {
    return;
  }
  pendingExactViewers.set(viewerSessionId, request);
  const deadline = Date.now() + EXACT_VIEWER_INPUT_READY_TIMEOUT_MS;
  let lastError: unknown = null;
  do {
    if (!isLatestExactViewerRequest(request)) {
      pendingExactViewers.delete(viewerSessionId);
      throw new SupersededExactViewerInputError(
        `Exact viewer input ${viewerSessionId} was superseded by a newer control session`
      );
    }
    try {
      const state = await window.persistentDesktopPublisher.discoverOrchestration(request);
      const sourceDataChannelId = state.sessions
        .find(session => session.sessionId === viewerSessionId)
        ?.dataChannels?.find(
          channel =>
            channel.location === 'local' &&
            channel.dataChannelName === CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL &&
            typeof channel.id === 'number'
        )?.id;
      if (typeof sourceDataChannelId !== 'number') {
        throw new Error('Exact viewer local input descriptor is not available yet');
      }
      await attachPersistentCloudflareRealtimeViewerInput(viewerSessionId);
      pendingExactViewers.delete(viewerSessionId);
      attachedViewers.add(viewerSessionId);
      attachedViewerScopes.set(viewerSessionId, request);
      logPublisherEvent('viewer-input-attached-exact', {
        viewerSessionId,
        attachedViewers: attachedViewers.size,
      });
      return;
    } catch (error) {
      if (!isLatestExactViewerRequest(request)) {
        pendingExactViewers.delete(viewerSessionId);
        throw new SupersededExactViewerInputError(
          `Exact viewer input ${viewerSessionId} was superseded by a newer control session`
        );
      }
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      // The publisher renderer is intentionally hidden. Mirror this bounded
      // attachment diagnostic through the existing status bridge so managed
      // rollout logs expose why an exact viewer is not protocol-ready.
      window.persistentDesktopPublisher.reportStatus({
        state: 'publishing',
        publisherSessionId: publisherSessionId ?? undefined,
        sessionId: request.sessionId,
        viewerSessionId,
        message: `Waiting for exact viewer input ${viewerSessionId}: ${message}`,
      });
      logPublisherEvent('viewer-input-attach-pending', { viewerSessionId, message });
      if (Date.now() >= deadline) break;
      await new Promise<void>(resolve =>
        window.setTimeout(resolve, EXACT_VIEWER_INPUT_RETRY_DELAY_MS)
      );
    }
  } while (Date.now() < deadline);
  throw new Error(
    `Exact viewer input ${viewerSessionId} did not become ready: ${
      lastError instanceof Error ? lastError.message : String(lastError ?? 'unknown error')
    }`
  );
};

const pollOrchestration = async () => {
  if (!CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED) return;
  if (orchestrationScopes.size === 0) return;
  try {
    for (const viewerSessionId of [...attachedViewers]) {
      if (hasPersistentCloudflareRealtimeViewerInput(viewerSessionId)) continue;
      attachedViewers.delete(viewerSessionId);
      const viewerScope = attachedViewerScopes.get(viewerSessionId);
      attachedViewerScopes.delete(viewerSessionId);
      if (viewerScope) {
        pendingExactViewers.set(viewerSessionId, viewerScope);
      }
      logPublisherEvent('viewer-input-detached', { viewerSessionId });
    }
    // Viewer creation already knows the exact Cloudflare control session. Attach
    // it directly so input readiness never waits for an eventually-consistent
    // KV prefix listing. Creation and DataChannel establishment are separate
    // requests, so keep retrying until the local viewer channel exists.
    for (const [viewerSessionId, viewerScope] of [...pendingExactViewers]) {
      if (!isLatestExactViewerRequest(viewerScope)) {
        pendingExactViewers.delete(viewerSessionId);
        continue;
      }
      try {
        await attachPersistentCloudflareRealtimeViewerInput(viewerSessionId);
        pendingExactViewers.delete(viewerSessionId);
        attachedViewers.add(viewerSessionId);
        attachedViewerScopes.set(viewerSessionId, viewerScope);
        logPublisherEvent('viewer-input-attached-exact', {
          viewerSessionId,
          attachedViewers: attachedViewers.size,
        });
      } catch (error) {
        logPublisherEvent('viewer-input-attach-pending', {
          viewerSessionId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    for (const request of orchestrationScopes.values()) {
      const state = await window.persistentDesktopPublisher.discoverOrchestration(request);
      logPublisherEvent('source-discovery', {
        agentId: request.agentId,
        deviceId: request.deviceId,
        sessionId: request.sessionId,
        streamId: request.streamId,
        workspaceId: request.workspaceId,
        scopeKey: orchestrationScopeKey(request),
        sourceScopeKey: publisherSourceKey(request),
        sessions: state.sessions.length,
        attachedViewers: attachedViewers.size,
      });
      for (const session of state.sessions) {
        const inputDescriptor = session.dataChannels?.find(
          channel =>
            channel.location === 'local' &&
            channel.dataChannelName === CLOUDFLARE_REMOTE_DESKTOP_INPUT_CHANNEL
        );
        if (
          session.participantRole !== 'viewer' ||
          typeof inputDescriptor?.id !== 'number' ||
          attachedViewers.has(session.sessionId)
        )
          continue;
        await attachPersistentCloudflareRealtimeViewerInput(session.sessionId);
        attachedViewers.add(session.sessionId);
        attachedViewerScopes.set(session.sessionId, request);
        logPublisherEvent('viewer-input-attached', {
          ...publisherScopeDetails(request),
          sessionId: request.sessionId,
          viewerSessionId: session.sessionId,
        });
      }
    }
  } catch (error) {
    console.warn('[PersistentDesktopPublisher] orchestration poll failed', error);
  } finally {
    if (CLOUDFLARE_REALTIME_CONTROL_PLANE_ENABLED) {
      pollTimer = window.setTimeout(pollOrchestration, 1_000);
    }
  }
};

const applyOrchestration = async (request: PersistentDesktopPublisherOrchestration) => {
  if (!isLatestExactViewerRequest(request)) return;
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
    if (captureKey(active) !== captureKey(request)) {
      const nextCapture = await captureTarget(request);
      await replacePersistentCloudflareRealtimeCapture(nextCapture);
      capture?.getTracks().forEach(track => track.stop());
      capture = nextCapture;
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
    return;
  }
  if (pollTimer != null) window.clearTimeout(pollTimer);
  stopHeartbeat('publisher-source-changed');
  await stopPersistentCloudflareRealtimePublisher();
  capture?.getTracks().forEach(track => track.stop());
  orchestrationScopes.clear();
  attachedViewers.clear();
  attachedViewerScopes.clear();
  pendingExactViewers.clear();
  if (request.viewerSessionId) pendingExactViewers.set(request.viewerSessionId, request);
  active = request;
  orchestrationScopes.set(orchestrationScopeKey(request), request);
  capture = await captureTarget(request);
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
    onInput: (packet, viewerSessionId) =>
      window.persistentDesktopPublisher.dispatchInput(
        attachedViewerScopes.get(viewerSessionId) ?? active ?? request,
        packet
      ),
    onDisconnectDiagnostic: diagnostic => {
      logPublisherEvent('disconnect-diagnostic', {
        ...publisherScopeDetails(request),
        reason: diagnostic.reason,
        reconnectAttempt: diagnostic.reconnectAttempt,
      });
      window.persistentDesktopPublisher.reportStatus({
        state: 'reconnecting',
        sessionId: request.sessionId,
        disconnectDiagnostic: diagnostic,
      });
    },
    onPublished: source => {
      // connectInternal() also runs after an ICE/peer failure. The original
      // bootstrap result is therefore not a durable publisher identity: every
      // successful republish must replace the session advertised to the
      // supervisor and viewer-source discovery.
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
      logPublisherEvent('publisher-state', { ...publisherScopeDetails(request), state });
      if (state === 'connected') {
        // onPublished is the stronger readiness boundary and runs before the
        // connected notification. Do not downgrade the newly published session.
        return;
      }
      if (state === 'reconnecting') {
        stopHeartbeat('publisher-reconnecting');
      }
      window.persistentDesktopPublisher.reportStatus({
        state: state === 'reconnecting' ? 'reconnecting' : 'publishing',
        sessionId: request.sessionId,
      });
    },
  });
  // onPublished owns the ready transition for both initial publication and all
  // later reconnects. Keep the bootstrap result referenced so a malformed
  // implementation cannot silently complete without a publisher identity.
  if (!ready.publisherSessionId || publisherSessionId !== ready.publisherSessionId) {
    throw new Error('Persistent publisher bootstrap completed without publishing its session');
  }
  void pollOrchestration();
};

window.persistentDesktopPublisher.onOrchestrate(request => {
  if (request.viewerSessionId) {
    latestExactViewerByScope.set(orchestrationScopeKey(request), request.viewerSessionId);
  }
  const publisherReady = (operationTail = operationTail
    .catch(() => undefined)
    .then(() => applyOrchestration(request)));
  // Capture bootstrap/replacement stays serialized, but exact viewer channels
  // attach independently. A stale Cloudflare viewer in one chat must not block
  // another chat from reaching its own protocol-ready acknowledgement.
  void publisherReady
    .then(() => waitForExactViewerInput(request))
    .then(() => {
      if (!isLatestExactViewerRequest(request)) return;
      window.persistentDesktopPublisher.reportStatus({
        state: 'ready',
        publisherSessionId: publisherSessionId ?? undefined,
        sessionId: request.sessionId,
        viewerSessionId: request.viewerSessionId,
      });
    })
    .catch(error => {
      if (error instanceof SupersededExactViewerInputError) return;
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
      attachedViewers.clear();
      attachedViewerScopes.clear();
      pendingExactViewers.clear();
      latestExactViewerByScope.clear();
      window.persistentDesktopPublisher.reportStatus({ state: 'booted' });
    });
});
window.persistentDesktopPublisher.reportStatus({ state: 'booted' });
