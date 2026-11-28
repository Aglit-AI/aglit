import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { parseSessionAssetReference } from '../../types/src/session-asset-reference';
import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types/generated/runtime-api-types';
import type { PrivateNativeRuntimeRequest, PrivateNativeRuntimeStreamEvent } from '../../host-setup-shared/src/contracts/private-native-runtime';
import type { createMobileForegroundPublisher, MobileIceCandidate, MobilePublisherOptions, MobileStreamTarget } from './mobileLiveStream';

type Publisher = Pick<Awaited<ReturnType<typeof createMobileForegroundPublisher>>, 'acceptOffer' | 'addIceCandidate' | 'stop'>;
type PublisherCallbacks = Pick<MobilePublisherOptions, 'target' | 'onIceCandidate' | 'onStopped'>;
type Schema = Record<string, unknown>;
export type NativeStreamReply = { status: number; body: unknown; headers?: Record<string, string>; bodyBase64?: string };
export type NativeDesktopSnapshot = { base64: string; mimeType: 'image/jpeg'; width: number; height: number };
export type NativeStreamRuntimeOptions = {
  employeeId: string;
  deviceId: string;
  uuid(): string;
  encode(text: string): string;
  savePreviews?(snapshot: unknown): void;
  /** Resolve a real owned chat, or an explicitly native-owned stream-only binding. */
  assertSession(sessionId: string): void;
  state(): { name: string; platform: 'ios' | 'android'; width: number; height: number };
  validate(schema: Schema, value: unknown): void;
  createPublisher(options: PublisherCallbacks): Promise<Publisher>;
  publish(event: { type: 'live_stream_event'; sessionId: string; employeeId: string; event: LiveStream }): void;
};

type BrowserPresentation = { name: string; icon?: string };
type SavedPreview = { presentation?: BrowserPresentation; sessionId: string; kind: 'desktop' | 'browser'; filename: string; image: NativeDesktopSnapshot; bounds: { width: number; height: number }; timestamp: number };

type SignalEvent = { timestamp: number; type: 'answer' | 'ice' | 'error'; payload: Record<string, unknown> };
type Peer = {
  id: string; chatSessionId: string; createdAt: number; target: MobileStreamTarget;
  publisher?: Publisher; starting?: Promise<Publisher>; closing?: Promise<void>; closed: boolean;
  events: SignalEvent[]; wake: Set<() => void>; pendingIce: MobileIceCandidate[];
  offer?: string; answering?: Promise<void>; answer?: string;
  expiry?: ReturnType<typeof setTimeout>;
};

const FRAME_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/i;
const MAX_FRAME_BASE64_CHARS = 600_000;
const MAX_ASSET_BASE64_CHARS = 4 * 1024 * 1024; // At most 8 MiB for UTF-16 payload strings.
const MAX_FRAME_ASSETS = 32;

/** Validate the native JPEG envelope and SOF dimensions without retaining a
 * second decoded image. This accepts only actual bounded JPEG bytes. */
function validateDesktopSnapshot(value: NativeDesktopSnapshot) {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'base64,height,mimeType,width' || value.mimeType !== 'image/jpeg' ||
      !Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height) || value.width < 2 || value.height < 2 || value.width > 1024 || value.height > 1024 ||
      typeof value.base64 !== 'string' || value.base64.length < 16 || value.base64.length > MAX_FRAME_BASE64_CHARS ||
      value.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.base64)) failure(400, 'Invalid native desktop JPEG');
  const data = value.base64, alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const size = data.length / 4 * 3 - padding;
  if ((padding === 2 && (alphabet.indexOf(data[data.length - 3]) & 15) !== 0) ||
      (padding === 1 && (alphabet.indexOf(data[data.length - 2]) & 3) !== 0)) failure(400, 'Invalid native JPEG encoding');
  const byte = (offset: number) => {
    const group = Math.floor(offset / 3) * 4, index = offset % 3;
    const a = alphabet.indexOf(data[group + index]), b = alphabet.indexOf(data[group + index + 1]);
    return index === 0 ? (a << 2) | (b >> 4) : index === 1 ? ((a & 15) << 4) | (b >> 2) : ((a & 3) << 6) | b;
  };
  if (byte(0) !== 0xff || byte(1) !== 0xd8 || byte(size - 2) !== 0xff || byte(size - 1) !== 0xd9) failure(400, 'Native snapshot is not a complete JPEG');
  let offset = 2;
  while (offset + 8 < Math.min(size, 65536)) {
    if (byte(offset++) !== 0xff) break;
    while (byte(offset) === 0xff && offset < size) offset++;
    const marker = byte(offset++);
    if (marker === 0xda || marker === 0xd9) break;
    const length = (byte(offset) << 8) | byte(offset + 1);
    if (length < 2 || offset + length > size) break;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 8 || ((byte(offset + 3) << 8) | byte(offset + 4)) !== value.height ||
          ((byte(offset + 5) << 8) | byte(offset + 6)) !== value.width) failure(400, 'Native JPEG dimensions do not match');
      return;
    }
    offset += length;
  }
  failure(400, 'Native JPEG frame header is unavailable');
}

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
  const browser = new Map<string, LiveStream>();
  const assets = new Map<string, { sessionId: string; base64: string }>();
  const savedPreviews = new Map<string, SavedPreview>();
  let assetCharacters = 0;
  let invalidated = false;
  let viewerGeneration = 0;
  let creating: Promise<void> = Promise.resolve();
  let clock = 0;
  const timestamp = () => (clock = Math.max(Date.now(), clock + 1));

  function snapshot(sessionId: string, status: LiveStream['status'] = 'running') {
    if (!desktop.has(sessionId) && desktop.size >= 128) failure(409, 'Mobile stream descriptor limit reached');
    const state = options.state(), previous = desktop.get(sessionId), now = timestamp();
    if (!Number.isFinite(state.width) || !Number.isFinite(state.height) || state.width <= 0 || state.height <= 0 || state.width > 8192 || state.height > 8192) failure(503, 'Native display geometry unavailable');
    const stream: LiveStream = {
      streamId: 'display-1', appId: 'desktop', appName: 'Desktop', windowId: 'display:1', windowName: 'Desktop',
      displayName: 'Desktop', desktopPlatform: state.platform, displayId: 1,
      displayBounds: { x: 0, y: 0, width: state.width, height: state.height },
      timestamp: now, createdAt: previous?.createdAt ?? now, updatedAt: now,
      sessionId, employeeId: options.employeeId, status, type: 'desktop', frames: previous?.frames ?? [],
    };
    desktop.set(sessionId, stream);
    options.publish({ type: 'live_stream_event', sessionId, employeeId: options.employeeId, event: stream });
    return stream;
  }
  function snapshots(sessionId: string) {
    return { ...(desktop.has(sessionId) ? { 'display-1': desktop.get(sessionId)! } : {}),
      ...(browser.has(sessionId) ? { 'mobile-browser': browser.get(sessionId)! } : {}) };
  }
  function saveFrame(sessionId: string, image: NativeDesktopSnapshot, bounds: { width: number; height: number }): VisualFrame {
    validateDesktopSnapshot(image);
    if (![bounds.width, bounds.height].every(value => Number.isFinite(value) && value >= 2 && value <= 8192)) failure(400, 'Invalid native window geometry');
    const filename = options.uuid() + '.jpg';
    if (!FRAME_ID.test(filename) || assets.has(filename)) failure(500, 'Invalid native frame identifier');
    while (assets.size >= MAX_FRAME_ASSETS || assetCharacters + image.base64.length > MAX_ASSET_BASE64_CHARS) {
      const oldest = assets.entries().next().value;
      if (!oldest) failure(503, 'Native frame storage is unavailable');
      assetCharacters -= oldest[1].base64.length; assets.delete(oldest[0]);
    }
    assets.set(filename, { sessionId, base64: image.base64 }); assetCharacters += image.base64.length;
    const routing = new URLSearchParams({ employeeId: options.employeeId, deviceId: options.deviceId });
    return { type: 'visual',
      path: `/session-assets/sessions/${encodeURIComponent(sessionId)}/live-streams/mobile/${filename}?${routing}`,
      timestamp: timestamp(), captureWidth: image.width, captureHeight: image.height,
      viewportWidth: bounds.width, viewportHeight: bounds.height,
      displayBounds: { x: 0, y: 0, ...bounds }, devicePixelRatio: Math.min(image.width / bounds.width, image.height / bounds.height),
    };
  }
  function rememberPreview(sessionId: string, kind: SavedPreview['kind'], image: NativeDesktopSnapshot, bounds: SavedPreview['bounds'], frame: VisualFrame, presentation?: BrowserPresentation) {
    const key = `${sessionId}:${kind}`, filename = parseSessionAssetReference(frame.path).assetPath[2];
    savedPreviews.delete(key);
    savedPreviews.set(key, { sessionId, kind, filename, image, bounds, timestamp: frame.timestamp, ...(presentation ? { presentation } : {}) });
    let size = [...savedPreviews.values()].reduce((sum, item) => sum + item.image.base64.length, 0);
    while (savedPreviews.size > 16 || size > MAX_ASSET_BASE64_CHARS) {
      const first = savedPreviews.entries().next().value!;
      size -= first[1].image.base64.length; savedPreviews.delete(first[0]);
    }
    options.savePreviews?.({ version: 1, employeeId: options.employeeId, deviceId: options.deviceId, frames: [...savedPreviews.values()] });
  }
  function restorePreviews(saved: unknown) {
    if (invalidated) failure(410, 'Mobile stream runtime was invalidated');
    if (saved == null) return;
    // Read pre-rename preview snapshots only for the same employee and device.
    if (object(saved) && !('employeeId' in saved) &&
        saved.agentId === options.employeeId && saved.deviceId === options.deviceId) {
      const { agentId, ...snapshot } = saved;
      saved = { ...snapshot, employeeId: agentId };
    }
    if (assets.size || desktop.size || browser.size) failure(409, 'Restore previews before starting native capture');
    if (!object(saved) || Object.keys(saved).some(key => !['version', 'employeeId', 'deviceId', 'frames'].includes(key)) || saved.version !== 1 || saved.employeeId !== options.employeeId || saved.deviceId !== options.deviceId || !Array.isArray(saved.frames) || saved.frames.length > 16) failure(400, 'Invalid saved native previews');
    let size = 0;
    const seen = new Set<string>();
    for (const value of saved.frames) {
      if (!object(value) || Object.keys(value).some(key => !['sessionId', 'kind', 'filename', 'image', 'bounds', 'timestamp', 'presentation'].includes(key)) || !identifier(value.sessionId) || !['desktop', 'browser'].includes(String(value.kind)) || typeof value.filename !== 'string' || !FRAME_ID.test(value.filename) || !object(value.bounds) || Object.keys(value.bounds).some(key => !['width', 'height'].includes(key)) || ![value.bounds.width, value.bounds.height].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 2 && n <= 8192) || typeof value.timestamp !== 'number' || !Number.isFinite(value.timestamp) || value.timestamp <= 0) failure(400, 'Invalid saved native frame');
      if (value.presentation !== undefined && (value.kind !== 'browser' || !object(value.presentation) ||
          Object.keys(value.presentation).some(key => !['name', 'icon'].includes(key)) ||
          typeof value.presentation.name !== 'string' || !value.presentation.name.trim() || value.presentation.name.length > 256 ||
          (value.presentation.icon !== undefined && (typeof value.presentation.icon !== 'string' || value.presentation.icon.length > 8192))))
        failure(400, 'Invalid saved browser preview presentation');
      const record = value as unknown as SavedPreview;
      if (seen.has(record.filename) || seen.has(`${record.sessionId}:${record.kind}`)) failure(400, 'Duplicate saved native frame');
      seen.add(record.filename); seen.add(`${record.sessionId}:${record.kind}`);
      validateDesktopSnapshot(record.image);
      size += record.image.base64.length;
      if (size > MAX_ASSET_BASE64_CHARS) failure(400, 'Saved native previews exceed their limit');
      try { options.assertSession(record.sessionId); } catch { continue; }
      const routing = new URLSearchParams({ employeeId: options.employeeId, deviceId: options.deviceId });
      const frame: VisualFrame = { type: 'visual', path: `/session-assets/sessions/${encodeURIComponent(record.sessionId)}/live-streams/mobile/${record.filename}?${routing}`, timestamp: record.timestamp,
        captureWidth: record.image.width, captureHeight: record.image.height, viewportWidth: record.bounds.width, viewportHeight: record.bounds.height,
        displayBounds: { x: 0, y: 0, ...record.bounds }, devicePixelRatio: Math.min(record.image.width / record.bounds.width, record.image.height / record.bounds.height) };
      assets.set(record.filename, { sessionId: record.sessionId, base64: record.image.base64 }); assetCharacters += record.image.base64.length;
      const isBrowser = record.kind === 'browser';
      const stream: LiveStream = { streamId: isBrowser ? 'mobile-browser' : 'display-1', appId: isBrowser ? 'app.aglit.mobile-browser' : 'desktop', appName: isBrowser ? 'Browser' : 'Desktop',
        windowId: isBrowser ? 'mobile-browser' : 'display:1', windowName: isBrowser ? 'Browser' : 'Desktop', displayName: record.presentation?.name ?? (isBrowser ? 'Browser' : 'Desktop'), type: record.kind,
        ...(record.presentation?.icon ? { appIcon: record.presentation.icon } : {}),
        ...(isBrowser ? {} : { desktopPlatform: options.state().platform, displayId: 1, displayBounds: frame.displayBounds }),
        captureTransport: 'native-screenshot-frames', status: 'ended', frames: [frame], sessionId: record.sessionId, employeeId: options.employeeId,
        timestamp: record.timestamp, createdAt: record.timestamp, updatedAt: record.timestamp };
      (isBrowser ? browser : desktop).set(record.sessionId, stream);
      savedPreviews.set(`${record.sessionId}:${record.kind}`, record);
    }
  }
  function notify(peer: Peer) { for (const listener of [...peer.wake]) listener(); }
  function event(peer: Peer, type: SignalEvent['type'], payload: SignalEvent['payload']) {
    if (peer.closed || invalidated) return;
    if (peer.events.length >= 256) { void close(peer, 'Signaling event limit exceeded').catch(() => {}); return; }
    peer.events.push({ timestamp: timestamp(), type, payload }); notify(peer);
  }
  function close(peer: Peer, reason: string): Promise<void> {
    if (peer.closing) return peer.closing;
    peer.closed = true;
    if (peer.expiry) clearTimeout(peer.expiry);
    notify(peer); peer.pendingIce.length = 0;
    // Retain ownership until even a pending native startup has fully stopped.
    // A failed stop remains an ownership barrier rather than admitting overlap.
    peer.closing = Promise.resolve().then(async () => {
      const publisher = peer.publisher ?? await peer.starting?.catch(() => undefined);
      if (publisher) await publisher.stop(reason);
      if (peers.get(peer.id) === peer) peers.delete(peer.id);
    });
    return peer.closing;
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
      if ((source.employeeId !== undefined && source.employeeId !== options.employeeId) || (source.deviceId !== undefined && source.deviceId !== options.deviceId)) failure(403, 'Foreign phone or agent scope');
    }
    if (input.query.role !== undefined && input.query.role !== 'viewer') failure(403, 'Private web bridge is a viewer');
    if (['getRemoteDesktopWebRtcEvents', 'getRemoteDesktopWebRtcSession', 'deleteRemoteDesktopWebRtcSession', 'listEmployeeStreamDevices'].includes(input.operationId) && input.query.employeeId !== options.employeeId) failure(403, 'Explicit native agent scope required');
    return body;
  }
  function session(input: PrivateNativeRuntimeRequest, body: Record<string, unknown>) {
    let id: unknown = input.pathParams.sessionId ?? body.chatSessionId ?? body.sessionId;
    if (input.operationId === 'readSessionAsset') {
      const asset = parseSessionAssetReference(body.reference);
      const routing = new URLSearchParams(asset.reference.split('?')[1] ?? '');
      const stateAsset = asset.assetPath.join('/') === 'live-streams/state.json';
      const frameAsset = asset.assetPath.length === 3 && asset.assetPath[0] === 'live-streams' && asset.assetPath[1] === 'mobile' && FRAME_ID.test(asset.assetPath[2]);
      for (const key of routing.keys()) {
        // SecureMedia adds a timestamp on its image retry. It changes neither
        // the asset key nor authorization and is allowed only for JPEG reads.
        if (key === 't' && frameAsset) {
          const value = routing.get(key)!;
          if (routing.getAll(key).length !== 1 || !/^\d{1,16}$/.test(value) || !Number.isSafeInteger(Number(value))) failure(400, 'Invalid native frame cache timestamp');
          continue;
        }
        if (!['employeeId', 'deviceId'].includes(key) || routing.getAll(key).length !== 1 ||
          (key === 'employeeId' && routing.get(key) !== options.employeeId) ||
          (key === 'deviceId' && routing.get(key) !== options.deviceId)) failure(403, 'Foreign or unknown asset routing');
      }
      if ((!stateAsset && !frameAsset) || Object.keys(asset.query).some(key => key !== 't' || !frameAsset) ||
        (asset.employeeId !== undefined && asset.employeeId !== options.employeeId) ||
        (body.sessionId !== undefined && body.sessionId !== asset.sessionId) ||
        (frameAsset && (!asset.reference.startsWith('/session-assets/sessions/') || routing.get('employeeId') !== options.employeeId || routing.get('deviceId') !== options.deviceId))) failure(403, 'Only owned native live stream assets are available');
      id = asset.sessionId;
    }
    if (!identifier(id)) failure(400, 'Explicit owned chat or stream-only binding required');
    options.assertSession(id);
    return id;
  }
  async function create(sessionId: string, body: Record<string, unknown>) {
    if (body.registeredDeviceId !== undefined) failure(403, 'This private phone is not an enrolled peripheral');
    // Audio is optional. The phone publishes video and reports both audio
    // capabilities as false in its negotiated target instead of rejecting it.
    if ((body.streamType !== undefined && body.streamType !== 'desktop') ||
      (body.streamId !== undefined && body.streamId !== 'display-1') ||
      (body.appId !== undefined && body.appId !== 'desktop') ||
      (body.windowId !== undefined && !['display:1', '1'].includes(String(body.windowId))) ||
      (body.displayId !== undefined && body.displayId !== 1)) failure(400, 'The native mini desktop is the only available capture target');
    // Admission and target validation must precede any existing viewer teardown.
    options.assertSession(sessionId);
    const state = options.state();
    if (!Number.isFinite(state.width) || !Number.isFinite(state.height) || state.width <= 0 || state.height <= 0 || state.width > 8192 || state.height > 8192) failure(503, 'Native display geometry unavailable');
    const generation = viewerGeneration;
    const id = options.uuid();
    if (!identifier(id) || peers.has(id)) failure(500, 'Invalid native signaling identifier');
    const result = creating.then(async () => {
      if (invalidated || generation !== viewerGeneration) failure(410, 'Native stream scope changed');
      options.assertSession(sessionId);
      if (peers.has(id)) failure(500, 'Duplicate native signaling identifier');
      // There is one foreground publisher for this owned phone/agent runtime.
      // Switching from setup's stream-only viewer to a chat replaces its lease.
      try { await bounded(Promise.all([...peers.values()].map(peer => close(peer, 'Viewer replaced by an owned native session'))), 'Previous native capture teardown timed out'); }
      catch { failure(503, 'Previous native capture could not stop'); }
      if (invalidated || generation !== viewerGeneration) failure(410, 'Native stream scope changed');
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
        if (invalidated || generation !== viewerGeneration || peer.closed) { await close(peer, 'Native stream scope changed'); failure(410, 'Native stream scope changed'); }
        snapshot(sessionId);
        return { success: true, sessionId: id, chatSessionId: sessionId, streamId: target.streamId,
          iceServers: [], createdAt: peer.createdAt, hostReady: true,
          target: { streamType: 'desktop', appId: 'desktop', appName: 'Desktop', windowId: 'display:1', windowTitle: options.state().name, displayId: 1, captureSpeakerAudio: false, sendViewerMicrophoneAudio: false } };
      } catch (error) {
        await bounded(close(peer, 'Native capture could not start'), 'Native capture teardown timed out').catch(() => {});
        if (object(error) && Number.isInteger(error.status)) throw error;
        failure(503, error instanceof Error ? error.message : 'Native capture could not start');
      }
    });
    // Failed admission/startup must not poison the queue; retained peer teardown
    // failures still block a later publisher through close() above.
    creating = result.then(() => {}, () => {});
    return result;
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
    restorePreviews,
    hasPreview(sessionId: string) { if (invalidated) failure(410, 'Mobile stream runtime was invalidated'); options.assertSession(sessionId); return Boolean(desktop.get(sessionId)?.frames?.length || browser.get(sessionId)?.frames?.length); },
    ensureDesktop(sessionId: string): LiveStream {
      if (invalidated) failure(410, 'Mobile stream runtime was invalidated');
      if (!identifier(sessionId)) failure(400, 'Explicit owned chat binding required');
      options.assertSession(sessionId);
      const state = options.state();
      if (!Number.isFinite(state.width) || !Number.isFinite(state.height) || state.width <= 0 || state.height <= 0 || state.width > 8192 || state.height > 8192) failure(503, 'Native display geometry unavailable');
      const existing = desktop.get(sessionId);
      if (existing?.status === 'running' && existing.displayName === 'Desktop' && existing.desktopPlatform === state.platform &&
          existing.displayBounds?.x === 0 && existing.displayBounds.y === 0 &&
          existing.displayBounds.width === state.width && existing.displayBounds.height === state.height) return existing;
      return snapshot(sessionId);
    },
    /** Bytes are stored before their canonical path is announced. No filesystem
     * path or external URL is accepted; assets live only in this native host. */
    publishDesktopFrame(sessionId: string, image: NativeDesktopSnapshot) {
      if (invalidated) failure(410, 'Mobile stream runtime was invalidated');
      if (!identifier(sessionId)) failure(400, 'Explicit owned chat binding required');
      options.assertSession(sessionId);
      if (desktop.get(sessionId)?.status !== 'running') failure(410, 'Native desktop preview is no longer active');
      const stream = this.ensureDesktop(sessionId), frame = saveFrame(sessionId, image, stream.displayBounds!);
      const updated: LiveStream = { ...stream, frames: [frame], timestamp: frame.timestamp, updatedAt: frame.timestamp };
      desktop.set(sessionId, updated);
      rememberPreview(sessionId, 'desktop', image, { width: stream.displayBounds!.width, height: stream.displayBounds!.height }, frame);
      options.publish({ type: 'live_stream_event', sessionId, employeeId: options.employeeId, event: updated });
    },
    /** The real Browser window is a frame-backed stream, not another RTC publisher. */
    publishBrowserFrame(sessionId: string, image: NativeDesktopSnapshot, bounds: { width: number; height: number }, presentation?: BrowserPresentation) {
      if (invalidated) failure(410, 'Mobile stream runtime was invalidated');
      if (!identifier(sessionId)) failure(400, 'Explicit owned chat binding required');
      options.assertSession(sessionId);
      if (desktop.get(sessionId)?.status !== 'running') failure(410, 'Native desktop preview is no longer active');
      const frame = saveFrame(sessionId, image, bounds), previous = browser.get(sessionId);
      const stream: LiveStream = { streamId: 'mobile-browser', appId: 'app.aglit.mobile-browser', appName: 'Browser',
        windowId: 'mobile-browser', windowName: presentation?.name ?? 'Browser', displayName: presentation?.name ?? 'Browser', type: 'browser',
        ...(presentation?.icon ? { appIcon: presentation.icon } : {}),
        captureTransport: 'native-screenshot-frames', frames: [frame], status: 'running',
        timestamp: frame.timestamp, createdAt: previous?.createdAt ?? frame.timestamp, updatedAt: frame.timestamp,
        sessionId, employeeId: options.employeeId };
      browser.set(sessionId, stream);
      rememberPreview(sessionId, 'browser', image, bounds, frame, presentation);
      options.publish({ type: 'live_stream_event', sessionId, employeeId: options.employeeId, event: stream });
    },
    handles(operationId: string) { return operations.has(operationId); },
    openSignaling(input: PrivateNativeRuntimeRequest, listener: (event: PrivateNativeRuntimeStreamEvent) => void) {
      let peer: Peer;
      let cursor: number;
      try {
        const body = admit(input);
        if (input.operationId !== 'getRemoteDesktopWebRtcEvents') failure(400, 'Signaling event operation required');
        const sessionId = session(input, body);
        cursor = integer(input.query.since, 0, Number.MAX_SAFE_INTEGER);
        peer = ownedPeer(sessionId, input.pathParams.webrtcSessionId);
        if (peer.wake.size >= 2) failure(429, 'Too many signaling subscriptions');
      } catch (error) {
        const status = object(error) && Number.isInteger(error.status) ? Number(error.status) : 400;
        listener({ type: 'open', status, headers: { 'content-type': 'application/json' } });
        listener({ type: 'data', bytesBase64: options.encode(JSON.stringify({
          error: error instanceof Error ? error.message : 'Native signaling unavailable',
        })) });
        listener({ type: 'end' });
        return () => {};
      }

      // One subscription both replays events from the viewer's cursor and wakes
      // immediately for future ICE and answers. Cancellation releases its lease.
      const disconnect = () => {
        clearInterval(heartbeat);
        peer.wake.delete(publish);
      };
      const publish = () => {
        try {
          if (peer.closed || invalidated) {
            disconnect();
            listener({ type: 'end' });
            return;
          }
          const events = peer.events.filter(event => event.timestamp > cursor);
          if (events.length) cursor = events[events.length - 1].timestamp;
          const data = 'data: ' + JSON.stringify({ events }) + '\n\n';
          listener({ type: 'data', bytesBase64: options.encode(data) });
        } catch {
          // A disconnected viewer must not interrupt the publisher callback.
          disconnect();
        }
      };
      const heartbeat = setInterval(() => {
        renew(peer);
        publish();
      }, 15_000);
      peer.wake.add(publish);
      try {
        listener({ type: 'open', status: 200, headers: {
          'content-type': 'text/event-stream', 'cache-control': 'no-store',
        } });
        publish();
      } catch (error) {
        disconnect();
        throw error;
      }
      return disconnect;
    },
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
            return ok({ events: [], snapshots: input.query.includeSnapshots !== 'false' ? snapshots(sessionId) : {} });
          }
          case 'getLiveStreamState': return ok(snapshots(sessionId));
          case 'readSessionAsset': {
            const asset = parseSessionAssetReference(body.reference);
            if (asset.assetPath.join('/') === 'live-streams/state.json') return ok(snapshots(sessionId));
            const stored = assets.get(asset.assetPath[2]);
            if (!stored || stored.sessionId !== sessionId) failure(404, 'Native preview frame expired or unavailable');
            return { status: 200, body: null, bodyBase64: stored.base64, headers: {
              'content-type': 'image/jpeg', 'cache-control': 'private, no-store',
            } };
          }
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
      viewerGeneration++;
      await Promise.allSettled([creating, ...[...peers.values()].map(peer => close(peer, 'Product document changed'))]);
    },
    async invalidate() {
      if (invalidated) return;
      invalidated = true; viewerGeneration++;
      await Promise.allSettled([creating, ...[...peers.values()].map(peer => close(peer, 'Mobile runtime invalidated'))]);
      desktop.clear(); browser.clear(); assets.clear(); savedPreviews.clear(); assetCharacters = 0;
    },
  };
}
