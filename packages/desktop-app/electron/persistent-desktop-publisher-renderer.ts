import {
  attachPersistentCloudflareRealtimeViewerInput,
  bootstrapPersistentCloudflareRealtimePublisher,
  replacePersistentCloudflareRealtimeCapture,
  stopPersistentCloudflareRealtimePublisher,
} from '../src/components/chat/live-stream/persistentCloudflareRealtimePublisher';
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

const publisherSourceKey = (value: PersistentDesktopPublisherOrchestration): string =>
  [value.deviceId, value.workspaceId, value.agentId, value.streamId].join('\u001f');
const orchestrationScopeKey = (value: PersistentDesktopPublisherOrchestration): string =>
  [value.deviceId, value.workspaceId, value.sessionId, value.agentId, value.streamId].join('\u001f');
const captureKey = (value: PersistentDesktopPublisherOrchestration): string =>
  [value.streamId, value.streamType, value.displayId, value.appId, value.windowId].join('\u001f');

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
  return navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
};

const pollOrchestration = async () => {
  if (orchestrationScopes.size === 0) return;
  try {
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
        if (session.participantRole !== 'viewer' || attachedViewers.has(session.sessionId))
          continue;
        await attachPersistentCloudflareRealtimeViewerInput(session.sessionId);
        attachedViewers.add(session.sessionId);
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
    pollTimer = window.setTimeout(pollOrchestration, 1_000);
  }
};

const applyOrchestration = async (request: PersistentDesktopPublisherOrchestration) => {
  if (active && publisherSourceKey(active) === publisherSourceKey(request)) {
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
    onInput: packet => window.persistentDesktopPublisher.dispatchInput(request, packet),
    onStateChange: state => {
      logPublisherEvent('publisher-state', { ...publisherScopeDetails(request), state });
      window.persistentDesktopPublisher.reportStatus({
        state:
          state === 'connected'
            ? 'ready'
            : state === 'reconnecting'
              ? 'reconnecting'
              : 'publishing',
        sessionId: request.sessionId,
      });
    },
  });
  window.persistentDesktopPublisher.reportStatus({
    state: 'ready',
    publisherSessionId: ready.publisherSessionId,
    sessionId: request.sessionId,
  });
  startHeartbeat(request, ready.publisherSessionId);
  logPublisherEvent('publisher-ready', {
    ...publisherScopeDetails(request),
    publisherSessionId: ready.publisherSessionId,
    sessionId: request.sessionId,
  });
  void pollOrchestration();
};

window.persistentDesktopPublisher.onOrchestrate(request => {
  operationTail = operationTail
    .catch(() => undefined)
    .then(() => applyOrchestration(request))
    .catch(error =>
      window.persistentDesktopPublisher.reportStatus({
        state: 'failed',
        sessionId: request.sessionId,
        message: error instanceof Error ? error.message : String(error),
      })
    );
});
window.persistentDesktopPublisher.reportStatus({ state: 'booted' });
