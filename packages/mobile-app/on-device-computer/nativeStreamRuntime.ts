import type { LiveStream } from '@aglit-ai/types';
import { parseSessionAssetReference } from '../../types/src/session-asset-reference';
import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types/generated/runtime-api-types';
import type { PrivateNativeRuntimeRequest } from '../../host-setup-shared/src/contracts/private-native-runtime';
import type { createMobileForegroundPublisher, MobileIceCandidate, MobilePublisherOptions, MobileStreamTarget } from './mobileLiveStream';

type Publisher = Pick<Awaited<ReturnType<typeof createMobileForegroundPublisher>>, 'acceptOffer' | 'addIceCandidate' | 'stop'>;
type PublisherCallbacks = Pick<MobilePublisherOptions, 'target' | 'onIceCandidate' | 'onStopped'>;
type Schema = Record<string, unknown>;
export type NativeStreamReply = { status: number; body: unknown };
export type NativeStreamRuntimeOptions = {
  agentId: string;
  deviceId: string;
  uuid(): string;
  /** Resolve a real owned chat, or an explicitly native-owned stream-only binding. */
  assertSession(sessionId: string): void;
  state(): { name: string; platform: 'ios' | 'android'; width: number; height: number };
  validate(schema: Schema, value: unknown): void;
  createPublisher(options: PublisherCallbacks): Promise<Publisher>;
  publish(event: { type: 'live_stream_event'; sessionId: string; agentId: string; event: LiveStream }): void;
};

type SignalEvent = { timestamp: number; type: 'answer' | 'ice' | 'error'; payload: Record<string, unknown> };
type Peer = {
  id: string; chatSessionId: string; createdAt: number; target: MobileStreamTarget;
  publisher?: Publisher; starting?: Promise<Publisher>; closed: boolean;
  events: SignalEvent[]; wake: Set<() => void>; pendingIce: MobileIceCandidate[];
  offer?: string; answering?: Promise<void>; answer?: string;
  expiry?: ReturnType<typeof setTimeout>;
};

const operations = new Set([
  'startDesktopLiveStream', 'stopDesktopLiveStream', 'getSessionLiveStreams', 'getLiveStreamState', 'readSessionAsset',
  'listEmployeeStreamDevices', 'createRemoteDesktopWebRtcSession', 'connectRemoteDesktopWebRtcHost',
  'setRemoteDesktopWebRtcOffer', 'setRemoteDesktopWebRtcAnswer', 'addRemoteDesktopWebRtcIceCandidate',
  'getRemoteDesktopWebRtcEvents', 'getRemoteDesktopWebRtcSession', 'deleteRemoteDesktopWebRtcSession',
]);
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,255}$/.test(value);
function failure(status: number, message: string): never { throw Object.assign(new Error(message), { status }); }
function bounded<T>(promise: Promise<T>, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error(message), { status: 503 })), 30000);
    void promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}
function integer(value: unknown, fallback: number, maximum: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) failure(400, 'Integer query required');
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0 || result > maximum) failure(400, 'Query outside its limit');
  return result;
}
function ice(value: unknown): MobileIceCandidate {
  if (!object(value) || Object.keys(value).some(key => !['candidate', 'sdpMid', 'sdpMLineIndex', 'usernameFragment'].includes(key)) ||
    typeof value.candidate !== 'string' || !value.candidate || value.candidate.length > 8192 ||
    ['sdpMid', 'usernameFragment'].some(key => value[key] !== undefined && value[key] !== null && (typeof value[key] !== 'string' || (value[key] as string).length > 256)) ||
    (value.sdpMLineIndex !== undefined && value.sdpMLineIndex !== null && (!Number.isSafeInteger(value.sdpMLineIndex) || Number(value.sdpMLineIndex) < 0))) failure(400, 'Closed ICE candidate required');
  return value as MobileIceCandidate;
}

/** Private native signaling for the existing web viewer. No listener, public
 * registration, laptop assignment, or remote authorization exception is created.
 * Capture starts only through the caller's actual native publisher factory.
 */
export function createMobileNativeStreamRuntime(options: NativeStreamRuntimeOptions) {
  const peers = new Map<string, Peer>();
  const desktop = new Map<string, LiveStream>();
  let invalidated = false;
  let clock = 0;
  const timestamp = () => (clock = Math.max(Date.now(), clock + 1));

  function snapshot(sessionId: string, status: LiveStream['status'] = 'running') {
    if (!desktop.has(sessionId) && desktop.size >= 128) failure(409, 'Mobile stream descriptor limit reached');
    const state = options.state(), previous = desktop.get(sessionId), now = timestamp();
    if (!Number.isFinite(state.width) || !Number.isFinite(state.height) || state.width <= 0 || state.height <= 0 || state.width > 8192 || state.height > 8192) failure(503, 'Native display geometry unavailable');
    const stream: LiveStream = {
      streamId: 'display-1', appId: 'desktop', appName: 'Desktop', windowId: 'display:1', windowName: state.name,
      displayName: state.name, desktopPlatform: state.platform, displayId: 1,
      displayBounds: { x: 0, y: 0, width: state.width, height: state.height },
      timestamp: now, createdAt: previous?.createdAt ?? now, updatedAt: now,
      sessionId, agentId: options.agentId, status, type: 'desktop', frames: [],
    };
    desktop.set(sessionId, stream);
    options.publish({ type: 'live_stream_event', sessionId, agentId: options.agentId, event: stream });
    return stream;
  }
  function notify(peer: Peer) { for (const listener of [...peer.wake]) listener(); }
  function event(peer: Peer, type: SignalEvent['type'], payload: SignalEvent['payload']) {
    if (peer.closed || invalidated) return;
    if (peer.events.length >= 256) { void close(peer, 'Signaling event limit exceeded'); return; }
    peer.events.push({ timestamp: timestamp(), type, payload }); notify(peer);
  }
  async function close(peer: Peer, reason: string) {
    if (peer.closed) return;
    peer.closed = true;
    if (peer.expiry) clearTimeout(peer.expiry);
    peers.delete(peer.id); notify(peer); peer.pendingIce.length = 0;
    if (peer.publisher) await peer.publisher.stop(reason);
    else void peer.starting?.then(publisher => publisher.stop(reason)).catch(() => {});
  }
  function renew(peer: Peer) {
    if (peer.expiry) clearTimeout(peer.expiry);
    peer.expiry = setTimeout(() => { void close(peer, 'Viewer signaling lease expired').catch(() => {}); }, 90000);
  }
  function ownedPeer(sessionId: string, id: string) {
    const peer = peers.get(id);
    if (!peer || peer.closed) failure(404, 'Mobile signaling session unavailable');
    if (peer.chatSessionId !== sessionId) failure(403, 'Foreign mobile signaling scope');
    renew(peer); return peer;
  }
  function admit(input: PrivateNativeRuntimeRequest) {
    if (invalidated) failure(410, 'Mobile stream runtime was invalidated');
    if (!object(input) || input.version !== 1 || !operations.has(input.operationId) ||
      Object.keys(input).some(key => !['version', 'operationId', 'pathParams', 'query', 'body'].includes(key)) || !object(input.pathParams) || !object(input.query)) failure(400, 'Closed native stream request required');
    const route = RUNTIME_API_ROUTE_DEFS[input.operationId as keyof typeof RUNTIME_API_ROUTE_DEFS];
    if (Object.keys(input.pathParams).some(key => !route.params.includes(key)) || route.params.some(key => !identifier(input.pathParams[key])) ||
      Object.keys(input.query).some(key => !route.queryParams.includes(key)) || Object.values(input.query).some(value => typeof value !== 'string' || value.length > 512)) failure(400, 'Unknown or invalid stream selectors');
    if (route.requestBodySchema) {
      // startDesktopLiveStream is the sole optional body among supported POSTs.
      const body = input.body === undefined && input.operationId === 'startDesktopLiveStream' ? {} : input.body;
      options.validate({ ...route.requestBodySchema, additionalProperties: false }, body);
    } else if (input.body !== undefined) failure(400, 'Unexpected stream request body');
    const body = object(input.body) ? input.body : {};
    for (const source of [input.pathParams, input.query, body]) {
      if ((source.agentId !== undefined && source.agentId !== options.agentId) || (source.deviceId !== undefined && source.deviceId !== options.deviceId)) failure(403, 'Foreign phone or agent scope');
    }
    if (input.query.role !== undefined && input.query.role !== 'viewer') failure(403, 'Private web bridge is a viewer');
    if (['getRemoteDesktopWebRtcEvents', 'getRemoteDesktopWebRtcSession', 'deleteRemoteDesktopWebRtcSession', 'listEmployeeStreamDevices'].includes(input.operationId) && input.query.agentId !== options.agentId) failure(403, 'Explicit native agent scope required');
    return body;
  }
  function session(input: PrivateNativeRuntimeRequest, body: Record<string, unknown>) {
    let id: unknown = input.pathParams.sessionId ?? body.chatSessionId ?? body.sessionId;
    if (input.operationId === 'readSessionAsset') {
      const asset = parseSessionAssetReference(body.reference);
      const routing = new URLSearchParams(asset.reference.split('?')[1] ?? '');
      for (const key of routing.keys()) {
        if (!['agentId', 'deviceId'].includes(key) || routing.getAll(key).length !== 1 ||
          (key === 'agentId' && routing.get(key) !== options.agentId) ||
          (key === 'deviceId' && routing.get(key) !== options.deviceId)) failure(403, 'Foreign or unknown asset routing');
      }
      if (asset.assetPath.join('/') !== 'live-streams/state.json' || Object.keys(asset.query).length ||
        (asset.agentId !== undefined && asset.agentId !== options.agentId) ||
        (body.sessionId !== undefined && body.sessionId !== asset.sessionId)) failure(403, 'Only the owned live stream state asset is available');
      id = asset.sessionId;
    }
    if (!identifier(id)) failure(400, 'Explicit owned chat or stream-only binding required');
    options.assertSession(id);
    return id;
  }
  async function create(sessionId: string, body: Record<string, unknown>) {
    if (peers.size >= 2) failure(409, 'Close an existing mobile viewer first');
    if (body.registeredDeviceId !== undefined) failure(403, 'This private phone is not an enrolled peripheral');
    if (body.captureSpeakerAudio === true || body.sendViewerMicrophoneAudio === true) failure(400, 'Audio publishing is unavailable on the mini computer');
    if ((body.streamType !== undefined && body.streamType !== 'desktop') ||
      (body.streamId !== undefined && body.streamId !== 'display-1') ||
      (body.appId !== undefined && body.appId !== 'desktop') ||
      (body.windowId !== undefined && !['display:1', '1'].includes(String(body.windowId))) ||
      (body.displayId !== undefined && body.displayId !== 1)) failure(400, 'The native mini desktop is the only available capture target');
    const id = options.uuid();
    if (!identifier(id) || peers.has(id)) failure(500, 'Invalid native signaling identifier');
    const target: MobileStreamTarget = { streamType: 'desktop', chatSessionId: sessionId, streamId: 'display-1', webrtcSessionId: id, appId: 'desktop', windowId: 'display:1', displayId: 1 };
    const peer: Peer = { id, chatSessionId: sessionId, createdAt: timestamp(), target, closed: false, events: [], wake: new Set(), pendingIce: [] };
    peers.set(id, peer); renew(peer);
    try {
      peer.starting = options.createPublisher({ target,
        onIceCandidate(candidate: MobileIceCandidate) { event(peer, 'ice', { candidate: ice(candidate) }); },
        onStopped(reason: string) {
          if (!peer.closed) { event(peer, 'error', { message: reason, code: 'mobile-capture-stopped', recoverable: false }); void close(peer, reason).catch(() => {}); }
        },
      });
      peer.publisher = await bounded(peer.starting, 'Native capture startup timed out');
      if (invalidated || peer.closed) { await peer.publisher.stop('Native stream scope changed'); failure(410, 'Native stream scope changed'); }
      snapshot(sessionId);
      return { success: true, sessionId: id, chatSessionId: sessionId, streamId: target.streamId,
        iceServers: [], createdAt: peer.createdAt, hostReady: true,
        target: { streamType: 'desktop', appId: 'desktop', appName: 'Desktop', windowId: 'display:1', windowTitle: options.state().name, displayId: 1, captureSpeakerAudio: false, sendViewerMicrophoneAudio: false } };
    } catch (error) {
      await close(peer, 'Native capture could not start').catch(() => {});
      if (object(error) && Number.isInteger(error.status)) throw error;
      failure(503, error instanceof Error ? error.message : 'Native capture could not start');
    }
  }
  async function offer(peer: Peer, body: Record<string, unknown>) {
    if (body.from !== undefined && body.from !== 'viewer') failure(403, 'Only viewer offers are admitted');
    if (typeof body.sdp !== 'string' || !body.sdp || body.sdp.length > 262144) failure(400, 'Bounded SDP offer required');
    if (peer.offer !== undefined && peer.offer !== body.sdp) failure(409, 'Create a new signaling session to replace an offer');
    if (!peer.answering) {
      peer.offer = body.sdp;
      peer.answering = (async () => {
        const answer = await bounded(peer.publisher!.acceptOffer({ type: 'offer', sdp: body.sdp as string }), 'Native SDP negotiation timed out');
        if (peer.closed || invalidated) failure(410, 'Mobile stream stopped during negotiation');
        if (answer.type !== 'answer' || !answer.sdp || answer.sdp.length > 262144) failure(503, 'Native publisher did not produce an answer');
        peer.answer = answer.sdp; event(peer, 'answer', { sdp: answer.sdp });
        for (const candidate of peer.pendingIce.splice(0)) await peer.publisher!.addIceCandidate(candidate);
      })();
    }
    try { await peer.answering; }
    catch (error) { await close(peer, 'Native SDP negotiation failed').catch(() => {}); throw error; }
    return { success: true };
  }
  async function poll(peer: Peer, query: PrivateNativeRuntimeRequest['query']) {
    const since = integer(query.since, 0, Number.MAX_SAFE_INTEGER), wait = integer(query.waitMs, 0, 30000);
    let events = peer.events.filter(item => item.timestamp > since);
    if (!events.length && wait && !peer.closed) {
      if (peer.wake.size >= 2) failure(429, 'Too many signaling polls');
      await new Promise<void>(resolve => {
        const finish = () => { clearTimeout(timer); peer.wake.delete(finish); resolve(); };
        const timer = setTimeout(finish, wait); peer.wake.add(finish);
      });
      if (invalidated || peer.closed) failure(410, 'Mobile signaling session stopped');
      events = peer.events.filter(item => item.timestamp > since);
    }
    return { success: true, events };
  }
  return {
    /** Native chat receipts can announce the real desktop before a viewer exists.
     * This is not a bridge operation and never starts capture or a peer. */
    ensureDesktop(sessionId: string): LiveStream {
      if (invalidated) failure(410, 'Mobile stream runtime was invalidated');
      if (!identifier(sessionId)) failure(400, 'Explicit owned chat binding required');
      options.assertSession(sessionId);
      const state = options.state();
      if (!Number.isFinite(state.width) || !Number.isFinite(state.height) || state.width <= 0 || state.height <= 0 || state.width > 8192 || state.height > 8192) failure(503, 'Native display geometry unavailable');
      const existing = desktop.get(sessionId);
      if (existing?.status === 'running' && existing.displayName === state.name && existing.desktopPlatform === state.platform &&
          existing.displayBounds?.x === 0 && existing.displayBounds.y === 0 &&
          existing.displayBounds.width === state.width && existing.displayBounds.height === state.height) return existing;
      return snapshot(sessionId);
    },
    handles(operationId: string) { return operations.has(operationId); },
    async request(input: PrivateNativeRuntimeRequest): Promise<NativeStreamReply> {
      try {
        const body = admit(input), sessionId = session(input, body);
        const ok = (value: unknown): NativeStreamReply => ({ status: 200, body: value });
        switch (input.operationId) {
          case 'listEmployeeStreamDevices': return { status: 503, body: { error: 'Private mobile host has no employee laptop assignment. Local capture uses its native capability.' } };
          case 'startDesktopLiveStream': {
            if (body.streamTransport !== undefined && body.streamTransport !== 'webrtc') failure(400, 'Native mobile streams use WebRTC');
            if (body.displayId !== undefined && body.displayId !== 1) failure(400, 'Only the mini desktop display is available');
            const stream = snapshot(sessionId);
            return ok({ success: true, streamId: stream.streamId, displayId: 1, displayBounds: stream.displayBounds, streamTransport: 'webrtc' });
          }
          case 'stopDesktopLiveStream':
            if (body.streamId !== undefined && body.streamId !== 'display-1') failure(400, 'Unknown native desktop stream');
            await Promise.all([...peers.values()].filter(peer => peer.chatSessionId === sessionId).map(peer => close(peer, 'Desktop stream stopped')));
            if (desktop.has(sessionId)) snapshot(sessionId, 'ended');
            return ok({ success: true });
          case 'getSessionLiveStreams': {
            integer(input.query.tail, 100, 1000); integer(input.query.since, 0, Number.MAX_SAFE_INTEGER);
            if (input.query.includeSnapshots !== undefined && !['true', 'false'].includes(String(input.query.includeSnapshots))) failure(400, 'Boolean snapshot query required');
            return ok({ events: [], snapshots: input.query.includeSnapshots !== 'false' && desktop.has(sessionId) ? { 'display-1': desktop.get(sessionId) } : {} });
          }
          case 'getLiveStreamState':
          case 'readSessionAsset': return ok(desktop.has(sessionId) ? { 'display-1': desktop.get(sessionId) } : {});
          case 'createRemoteDesktopWebRtcSession':
          case 'connectRemoteDesktopWebRtcHost': return ok(await create(sessionId, body));
          case 'deleteRemoteDesktopWebRtcSession': {
            const peer = peers.get(input.pathParams.webrtcSessionId);
            if (peer && peer.chatSessionId !== sessionId) failure(403, 'Foreign mobile signaling scope');
            if (peer) await close(peer, 'Viewer released its session');
            return ok({ success: true });
          }
          default: {
            const peer = ownedPeer(sessionId, input.pathParams.webrtcSessionId);
            if (input.operationId === 'setRemoteDesktopWebRtcOffer') return ok(await offer(peer, body));
            if (input.operationId === 'setRemoteDesktopWebRtcAnswer') failure(403, 'Answers are produced only by the native publisher');
            if (input.operationId === 'addRemoteDesktopWebRtcIceCandidate') {
              if (body.from !== undefined && body.from !== 'viewer') failure(403, 'Only viewer ICE is admitted');
              const candidate = ice(body.candidate);
              if (peer.answer) await peer.publisher!.addIceCandidate(candidate);
              else { if (peer.pendingIce.length >= 128) failure(429, 'ICE queue limit exceeded'); peer.pendingIce.push(candidate); }
              return ok({ success: true });
            }
            if (input.operationId === 'getRemoteDesktopWebRtcEvents') return ok(await poll(peer, input.query));
            return ok({ success: true, session: { sessionId: peer.id, chatSessionId: sessionId, streamId: peer.target.streamId, createdAt: peer.createdAt, hostReady: Boolean(peer.publisher), target: peer.target } });
          }
        }
      } catch (error) {
        const status = object(error) && Number.isInteger(error.status) ? Number(error.status) : 400;
        return { status, body: { error: error instanceof Error ? error.message : 'Native stream request failed' } };
      }
    },
    async releaseViewers() {
      await Promise.allSettled([...peers.values()].map(peer => close(peer, 'Product document changed')));
    },
    async invalidate() {
      if (invalidated) return;
      invalidated = true;
      await Promise.allSettled([...peers.values()].map(peer => close(peer, 'Mobile runtime invalidated')));
      desktop.clear();
    },
  };
}
