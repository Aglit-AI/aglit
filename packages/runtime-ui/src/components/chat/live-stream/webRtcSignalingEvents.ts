import { buildRuntimeApiPath, RuntimeApiEndpoint } from '@aglit-ai/types';
import { isCustomerHostGuestView } from '../../../api/customer-host-transport';
import { fetchNativeRuntimeStream, getRuntimeAPI } from '../../../api/runtime-api';
import { useNativeWorkspaceStore } from '../../../stores/nativeWorkspaceStore';
import { reportHandledError } from '../../../utils/handledErrors';

type SignalEvent = { type: string; timestamp: number; payload?: unknown };
type SignalingBatch = { events: SignalEvent[] };

async function requireSignalingResponse(response: Response): Promise<void> {
  if (response.ok) return;
  await response.body?.cancel().catch(() => {});
  reportHandledError('desktop_stream', 'WebRTC signaling stream unavailable', { status: response.status });
  throw Object.assign(new Error('WebRTC signaling stream unavailable'), { status: response.status });
}

export async function* subscribeWebRtcSignaling({
  sessionId, webRtcSessionId, employeeId, deviceId, role, since, signal,
}: {
  sessionId: string;
  webRtcSessionId: string;
  employeeId: string;
  deviceId?: string | null;
  role: 'host' | 'viewer';
  since: number;
  signal: AbortSignal;
}): AsyncGenerator<SignalingBatch> {
  const api = getRuntimeAPI();
  const pathname = buildRuntimeApiPath(RuntimeApiEndpoint.GET_REMOTE_DESKTOP_WEB_RTC_EVENTS, {
    sessionId,
    webrtcSessionId: webRtcSessionId,
  }, api.getContext() === 'remote' ? 'remote' : undefined);
  const query = new URLSearchParams({ employeeId, role, since: String(since) });
  if (deviceId) query.set('deviceId', deviceId);
  const remoteViewer = role === 'viewer' && api.getContext() === 'remote';
  if (remoteViewer) query.set('waitMs', '25000');
  // Local playback needs the same native authorization as session creation.
  // Peers and remote browsers keep their existing authenticated transport.
  const localNativeViewer = role === 'viewer' && api.getContext() === 'desktop' &&
    !isCustomerHostGuestView() && !useNativeWorkspaceStore.getState().selected &&
    (window.electronAPI as { runtimeStreams?: { webRtcViewerEvents?: boolean } } | undefined)
      ?.runtimeStreams?.webRtcViewerEvents === true;
  const fetchSignaling = (accept: string) => api.fetchRaw('GET', `${pathname}?${query}`, undefined, {
    sessionId,
    headers: { Accept: accept },
    cache: 'no-store',
    signal,
  });
  const response = localNativeViewer
    ? await fetchNativeRuntimeStream({
        routeKind: 'webrtc_viewer_events', sessionId, webrtcSessionId: webRtcSessionId, employeeId, since,
      }, signal)
    : await fetchSignaling('text/event-stream');
  await requireSignalingResponse(response);
  const contentType = response.headers.get('content-type');
  if (remoteViewer && contentType?.includes('application/json')) {
    // Older published guests use authenticated long polls. Keep their batches
    // on this subscription so a completed HTTP request never restarts the peer.
    let poll = response;
    let cursor = since;
    while (!signal.aborted) {
      const batch: (SignalingBatch & { success: boolean; sessionId: string }) | null = await poll.json();
      if (batch?.success !== true || batch.sessionId !== webRtcSessionId || !Array.isArray(batch.events)) {
        throw new Error('Invalid WebRTC signaling event batch');
      }
      for (const event of batch.events) {
        if (Number.isFinite(event?.timestamp)) cursor = Math.max(cursor, event.timestamp);
      }
      yield { events: batch.events };
      if (!batch.events.length) await new Promise<void>(resolve => setTimeout(resolve, 500));
      if (signal.aborted) return;
      query.set('since', String(cursor));
      poll = await fetchSignaling('application/json');
      await requireSignalingResponse(poll);
    }
    return;
  }
  if (!response.body || !contentType?.includes('text/event-stream')) {
    await response.body?.cancel().catch(() => {});
    throw Object.assign(new Error('Update the selected computer to start its live desktop.'), { status: 426 });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line.startsWith('data:')) continue;
        const batch: SignalingBatch = JSON.parse(line.slice(5));
        if (!batch || !Array.isArray(batch.events)) throw new Error('Invalid WebRTC signaling event batch');
        yield batch;
      }
      if (buffer.length > 1024 * 1024) throw new Error('WebRTC signaling event too large');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
