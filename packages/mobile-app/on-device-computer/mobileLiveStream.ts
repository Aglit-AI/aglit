import { directIcePolicy } from '../../host-setup-shared/src/contracts/direct-ice';
import { AppState } from 'react-native';
import { MediaStream, RTCPeerConnection, type RTCIceCandidate } from 'react-native-webrtc';
import { startMobileComputerCapture } from './mobileCapture';

export const MOBILE_INPUT_RELIABLE = 'aglit-input-reliable';
export const MOBILE_INPUT_VOLATILE = 'aglit-input-volatile';

export type MobileStreamTarget = {
  registeredDeviceId?: string;
  streamType: 'desktop' | 'app' | 'browser';
  chatSessionId: string;
  streamId: string;
  webrtcSessionId: string;
  appId?: string;
  windowId?: string;
  tabId?: number;
  displayId?: number;
};
type Coordinates = { x: number; y: number; coordinateSystem: 'viewport' | 'window' | 'display' | 'screen' };
type InputAction =
  | ({ type: 'click' | 'mouseDown' | 'mouseUp'; clickType: 'left' | 'right' | 'double' } & Coordinates)
  | ({ type: 'move' } & Coordinates)
  | { type: 'scroll'; deltaX?: number; deltaY?: number; x?: number; y?: number; coordinateSystem?: Coordinates['coordinateSystem'] }
  | { type: 'type'; text: string; sensitive?: boolean }
  | { type: 'key'; key: string; keyEvent?: 'press' | 'down' | 'up'; modifiers?: { shift?: boolean; control?: boolean; option?: boolean; command?: boolean } }
  | { type: 'focus'; focused: boolean };
export type MobileStreamInput = InputAction & {
  target: MobileStreamTarget;
  seq: number;
  sentAt: number;
  clientSentAtEpochMs?: number;
  inputDebugId?: string;
};
const { applyIceCandidatePolicy, applyIceSdpPolicy } = directIcePolicy();
export type MobileIceCandidate = { candidate: string; sdpMid?: string | null;
  sdpMLineIndex?: number | null; usernameFragment?: string | null };
type IceCandidate = MobileIceCandidate;
type Channel = ReturnType<RTCPeerConnection['createDataChannel']>;
type Description = { type: 'offer' | 'answer'; sdp: string };
const targetKeys = ['registeredDeviceId', 'streamType', 'chatSessionId', 'streamId', 'webrtcSessionId', 'appId', 'windowId', 'tabId', 'displayId'];
const baseKeys = ['target', 'seq', 'sentAt', 'clientSentAtEpochMs', 'inputDebugId', 'type'];
const coordinateKeys = ['x', 'y', 'coordinateSystem'];
const coordinateSystems = ['viewport', 'window', 'display', 'screen'];
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const closed = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const finite = (value: unknown, bound = 1_000_000): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= bound;
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;

function validateTarget(target: MobileStreamTarget) {
  if (!object(target) || !closed(target, targetKeys) ||
      !['desktop', 'app', 'browser'].includes(target.streamType) ||
      !['chatSessionId', 'streamId', 'webrtcSessionId'].every(key => text(target[key as keyof MobileStreamTarget], 256)) ||
      !['registeredDeviceId', 'appId', 'windowId'].every(key => target[key as keyof MobileStreamTarget] === undefined || text(target[key as keyof MobileStreamTarget], 256)) ||
      !['tabId', 'displayId'].every(key => target[key as keyof MobileStreamTarget] === undefined ||
        (Number.isSafeInteger(target[key as keyof MobileStreamTarget]) && (target[key as keyof MobileStreamTarget] as number) >= 0))) {
    throw new Error('A complete, closed mobile stream target binding is required.');
  }
}

/** A deliberately supported subset of the desktop input envelope. Unknown actions
 * and fields never reach app handlers; this provides no global OS input capability.
 */
function parseInput(raw: unknown, target: MobileStreamTarget): MobileStreamInput | undefined {
  if (typeof raw !== 'string' || raw.length > 16_384) return;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return; }
  if (!object(value) || !object(value.target) || !closed(value.target, targetKeys) ||
      !targetKeys.every(key => value.target && (value.target as Record<string, unknown>)[key] === target[key as keyof MobileStreamTarget]) ||
      !Number.isSafeInteger(value.seq) || (value.seq as number) < 0 || !finite(value.sentAt, Number.MAX_SAFE_INTEGER) ||
      (value.clientSentAtEpochMs !== undefined && !finite(value.clientSentAtEpochMs, Number.MAX_SAFE_INTEGER)) ||
      (value.inputDebugId !== undefined && !text(value.inputDebugId, 128))) return;
  const coords = () => finite(value.x) && finite(value.y) && coordinateSystems.includes(value.coordinateSystem as string);
  let keys: string[];
  switch (value.type) {
    case 'click':
    case 'mouseDown':
    case 'mouseUp':
      if (!coords() || !['left', 'right', 'double'].includes(value.clickType as string)) return;
      keys = [...coordinateKeys, 'clickType']; break;
    case 'move':
      if (!coords()) return;
      keys = coordinateKeys; break;
    case 'scroll':
      if ((!finite(value.deltaX) && value.deltaX !== undefined) || (!finite(value.deltaY) && value.deltaY !== undefined) ||
          (value.deltaX === undefined && value.deltaY === undefined) ||
          (value.x !== undefined && !finite(value.x)) || (value.y !== undefined && !finite(value.y)) ||
          (value.coordinateSystem !== undefined && !coordinateSystems.includes(value.coordinateSystem as string))) return;
      keys = [...coordinateKeys, 'deltaX', 'deltaY']; break;
    case 'type':
      if (!text(value.text, 8192) || (value.sensitive !== undefined && typeof value.sensitive !== 'boolean')) return;
      keys = ['text', 'sensitive']; break;
    case 'key':
      if (!text(value.key, 64) || (value.keyEvent !== undefined && !['press', 'down', 'up'].includes(value.keyEvent as string))) return;
      if (value.modifiers !== undefined && (!object(value.modifiers) ||
          !closed(value.modifiers, ['shift', 'control', 'option', 'command']) ||
          !Object.values(value.modifiers).every(item => typeof item === 'boolean'))) return;
      keys = ['key', 'keyEvent', 'modifiers']; break;
    case 'focus':
      if (typeof value.focused !== 'boolean') return;
      keys = ['focused']; break;
    default: return;
  }
  return closed(value, [...baseKeys, ...keys]) ? value as MobileStreamInput : undefined;
}

export type MobilePublisherOptions = {
  /** Caller must bind this to its authorized viewer/session, never untrusted input. */
  target: MobileStreamTarget;
  source?: 'app' | 'diagnostic' | 'view-render';
  viewTag?: number;
  onIceCandidate(candidate: IceCandidate): void;
  onInput(input: MobileStreamInput, signal: AbortSignal): void | Promise<void>;
  onStopped?(reason: string): void;
  onInputRejected?(reason: string): void;
};

/** Owns capture/peer only. Signaling transport, public API enrollment and viewer
 * authorization remain with the caller. Existing viewers can offer to acceptOffer.
 */
export async function createMobileForegroundPublisher(options: MobilePublisherOptions, diagnosticEcho = false) {
  validateTarget(options.target);
  const target = Object.freeze({ ...options.target });
  if (AppState.currentState !== 'active') throw new Error('Mobile publishing requires the foreground app.');
  const capture = await startMobileComputerCapture(options.source ?? 'app', options.viewTag);
  let peer: RTCPeerConnection;
  try { peer = new RTCPeerConnection({
    iceServers: diagnosticEcho ? [] : [{ urls: 'stun:stun.l.google.com:19302' }],
  }); }
  catch (error) { await capture.stop(); throw error; }
  const channels = new Map<string, Channel>();
  let closing: Promise<void> | undefined;
  let disconnected: ReturnType<typeof setTimeout> | undefined;
  let pending = 0;
  let queue = Promise.resolve();
  let count = 0;
  let interval = Date.now();
  const abort = new AbortController();
  const stop = (reason = 'Stopped by caller') => {
    if (closing) return closing;
    closing = (async () => {
      if (disconnected) clearTimeout(disconnected);
      abort.abort();
      appState.remove();
      capture.stream.getVideoTracks().forEach(track => { track.onended = null; });
      channels.forEach(channel => { channel.onmessage = null; channel.close(); });
      channels.clear();
      peer.onicecandidate = null;
      peer.ondatachannel = null;
      peer.onconnectionstatechange = null;
      peer.oniceconnectionstatechange = null;
      peer.close();
      try { await capture.stop(); } finally { options.onStopped?.(reason); }
    })();
    return closing;
  };
  const fail = (reason: string) => { void stop(reason).catch(() => {}); };
  const ended = () => fail('Native capture ended');
  const appState = AppState.addEventListener('change', state => { if (state !== 'active') fail('App left foreground'); });
  try {
    capture.stream.getVideoTracks().forEach(track => { track.onended = ended; peer.addTrack(track, capture.stream); });
  } catch (error) { await stop('Failed to attach capture track'); throw error; }
  const attach = (channel: Channel) => {
    if (![MOBILE_INPUT_RELIABLE, MOBILE_INPUT_VOLATILE].includes(channel.label) || channels.has(channel.label)) {
      channel.close(); return;
    }
    channels.set(channel.label, channel);
    let lastSeq = -1;
    channel.onmessage = (event: { data: unknown }) => {
      if (closing || AppState.currentState !== 'active') return;
      const now = Date.now();
      if (now - interval >= 1000) { interval = now; count = 0; }
      if (++count > 120 || pending >= 32) { fail('Input rate or queue limit exceeded'); return; }
      const input = parseInput(event.data, target);
      if (!input) {
        if (options.onInputRejected && channel.label === MOBILE_INPUT_RELIABLE) {
          let reason = 'invalid-envelope';
          try {
            const value = typeof event.data === 'string' && event.data.length <= 16384 ? JSON.parse(event.data) : null;
            if (object(value) && object(value.target)) {
              const unknown = Object.keys(value.target).filter(key => !targetKeys.includes(key));
              const mismatch = targetKeys.filter(key => (value.target as Record<string, unknown>)[key] !== target[key as keyof MobileStreamTarget]);
              reason = unknown.length ? 'unknown-target-fields' : mismatch.length ? 'target-mismatch:' + mismatch.join(',') : 'invalid-action';
            }
          } catch {}
          options.onInputRejected(reason);
        }
        return;
      }
      if (input.seq <= lastSeq || (channel.label === MOBILE_INPUT_VOLATILE && !['move', 'scroll'].includes(input.type))) return;
      lastSeq = input.seq;
      pending++;
      queue = queue.then(async () => {
        if (closing) return;
        await options.onInput(input, abort.signal);
        if (diagnosticEcho && capture.source === 'diagnostic' && channel.readyState === 'open' && channel.bufferedAmount < 32_768) {
          channel.send(event.data as string);
        }
      }).catch(() => { fail('App input dispatcher failed'); }).finally(() => { pending--; });
    };
  };
  peer.ondatachannel = (event: { channel: Channel }) => attach(event.channel);
  peer.onicecandidate = (event: { candidate: RTCIceCandidate | null }) => {
    if (!closing && event.candidate) {
      try {
        const candidate = applyIceCandidatePolicy(event.candidate.toJSON());
        if (candidate) options.onIceCandidate(candidate);
      } catch { fail('ICE signaling callback failed'); }
    }
  };
  const changed = () => {
    if (['failed', 'closed'].includes(peer.connectionState) || ['failed', 'closed'].includes(peer.iceConnectionState)) {
      fail('Peer connection failed or closed'); return;
    }
    if (peer.connectionState === 'disconnected' || peer.iceConnectionState === 'disconnected') {
      if (!disconnected) disconnected = setTimeout(() => fail('Peer disconnected'), 10_000);
    } else if (disconnected) { clearTimeout(disconnected); disconnected = undefined; }
  };
  peer.onconnectionstatechange = changed;
  peer.oniceconnectionstatechange = changed;
  const description = async (remote?: Description): Promise<Description> => {
    if (closing) throw new Error('Publisher is closed.');
    if (remote) {
      if (!text(remote.sdp, 262_144) || remote.type !== 'offer') throw new Error('A bounded SDP offer is required.');
      await peer.setRemoteDescription({ type: remote.type, sdp: applyIceSdpPolicy(remote.sdp) });
    } else if (!channels.size) {
      attach(peer.createDataChannel(MOBILE_INPUT_RELIABLE, { ordered: true }));
      attach(peer.createDataChannel(MOBILE_INPUT_VOLATILE, { ordered: false, maxRetransmits: 0 }));
    }
    const result = remote ? await peer.createAnswer() : await peer.createOffer();
    await peer.setLocalDescription(result);
    return { type: remote ? 'answer' : 'offer', sdp: applyIceSdpPolicy(result.sdp ?? '') };
  };
  if (AppState.currentState !== 'active') { await stop('App left foreground'); throw new Error('App left foreground while capture started.'); }
  return {
    source: capture.source,
    target,
    stream: capture.stream,
    createOffer: () => description(),
    acceptOffer: (offer: Description) => description(offer),
    async acceptAnswer(answer: Description) {
      if (closing || answer.type !== 'answer' || !text(answer.sdp, 262_144)) throw new Error('A bounded SDP answer is required for an active publisher.');
      await peer.setRemoteDescription({ type: answer.type, sdp: applyIceSdpPolicy(answer.sdp) });
    },
    async addIceCandidate(candidate: IceCandidate) {
      if (closing || !object(candidate) || !closed(candidate, ['candidate', 'sdpMid', 'sdpMLineIndex', 'usernameFragment']) ||
          !text(candidate.candidate, 8192) ||
          (candidate.sdpMid !== undefined && candidate.sdpMid !== null && !text(candidate.sdpMid, 256)) ||
          (candidate.usernameFragment !== undefined && candidate.usernameFragment !== null && !text(candidate.usernameFragment, 256)) ||
          (candidate.sdpMLineIndex !== undefined && candidate.sdpMLineIndex !== null && (!Number.isSafeInteger(candidate.sdpMLineIndex) || (candidate.sdpMLineIndex as number) < 0))) {
        throw new Error('Invalid ICE candidate or closed publisher.');
      }
      if (applyIceCandidatePolicy(candidate)) await peer.addIceCandidate(candidate);
    },
    getStats: () => peer.getStats(),
    stop,
  };
}

/** Manual QA only: explicit synthetic video, real peer transport, input echo and
 * receiver stats. The returned stream can be displayed with RTCView. No enrollment.
 */
export async function openMobileDiagnosticLoopback() {
  const target: MobileStreamTarget = { streamType: 'desktop', chatSessionId: 'manual-diagnostic',
    streamId: 'manual-diagnostic-video', webrtcSessionId: `diagnostic-${Date.now()}` };
  const receiver = new RTCPeerConnection({ iceServers: [] });
  receiver.addTransceiver('video', { direction: 'recvonly' });
  const input = receiver.createDataChannel(MOBILE_INPUT_RELIABLE, { ordered: true });
  receiver.createDataChannel(MOBILE_INPUT_VOLATILE, { ordered: false, maxRetransmits: 0 });
  const toReceiver: IceCandidate[] = [];
  const toPublisher: IceCandidate[] = [];
  let receiverReady = false;
  let publisherReady = false;
  let publisher: Awaited<ReturnType<typeof createMobileForegroundPublisher>> | undefined;
  let stream: MediaStream | undefined;
  let disposed = false;
  let rejectFailure: (reason: Error) => void = () => {};
  const failure = new Promise<never>((_, reject) => { rejectFailure = reject; });
  void failure.catch(() => {});
  const reject = (error: unknown) => rejectFailure(error instanceof Error ? error : new Error(String(error)));
  const bounded = <T>(promise: Promise<T>) => Promise.race([promise, failure]);
  // One deadline includes native capture startup, SDP, queued ICE and the echo.
  const deadline = setTimeout(() => reject(new Error('Diagnostic negotiation or roundtrip timed out.')), 15_000);
  const closeReceiver = () => {
    disposed = true;
    input.onopen = null;
    input.onmessage = null;
    receiver.ontrack = null;
    receiver.onicecandidate = null;
    receiver.close();
  };
  const stop = async () => {
    closeReceiver();
    await publisher?.stop('Diagnostic closed');
  };
  try {
    receiver.ontrack = (event: { streams: MediaStream[] }) => { stream = event.streams[0]; };
    receiver.onicecandidate = (event: { candidate: RTCIceCandidate | null }) => {
      if (disposed || !event.candidate) return;
      const candidate = event.candidate.toJSON();
      if (publisherReady && publisher) void publisher.addIceCandidate(candidate).catch(reject);
      else if (toPublisher.length < 32) toPublisher.push(candidate);
      else reject(new Error('Diagnostic publisher ICE queue overflow.'));
    };
    const creation = createMobileForegroundPublisher({ target, source: 'diagnostic',
      onInput: () => {}, onStopped: reason => { closeReceiver(); reject(new Error(reason)); }, onIceCandidate: candidate => {
        if (disposed) return;
        if (receiverReady) void receiver.addIceCandidate(candidate).catch(reject);
        else if (toReceiver.length < 32) toReceiver.push(candidate);
        else reject(new Error('Diagnostic receiver ICE queue overflow.'));
      } }, true);
    // Native startup may complete after the overall deadline. Dispose that late source.
    void creation.then(value => { if (disposed) void value.stop('Diagnostic cancelled').catch(() => {}); }, () => {});
    publisher = await bounded(creation);
    const nonce = `manual-loopback-${Date.now()}`;
    const roundTrip = new Promise<number>(resolve => {
      let sent = 0;
      input.onopen = () => {
        sent = Date.now();
        try { input.send(JSON.stringify({ type: 'type', text: nonce, target, seq: 1, sentAt: sent })); }
        catch (error) { reject(error); }
      };
      input.onmessage = (event: { data: unknown }) => {
        try { if (JSON.parse(String(event.data)).text === nonce) resolve(Date.now() - sent); } catch {}
      };
    });
    // Attach rejection handling while SDP/ICE are still being negotiated.
    void roundTrip.catch(() => {});
    const offer = await bounded(receiver.createOffer());
    await bounded(receiver.setLocalDescription(offer));
    const answer = await bounded(publisher.acceptOffer({ type: 'offer', sdp: offer.sdp ?? '' }));
    // Keep queueing during each awaited drain so new candidates cannot overtake it.
    while (toPublisher.length) await bounded(publisher.addIceCandidate(toPublisher.shift()!));
    publisherReady = true;
    await bounded(receiver.setRemoteDescription(answer));
    while (toReceiver.length) await bounded(receiver.addIceCandidate(toReceiver.shift()!));
    receiverReady = true;
    const roundTripMs = await bounded(roundTrip);
    if (!stream) throw new Error('Diagnostic receiver has no video stream.');
    const currentPublisher = publisher;
    return { source: 'diagnostic' as const, stream, roundTripMs,
      getStats: async () => ({ sender: await currentPublisher.getStats(), receiver: await receiver.getStats() }), stop };
  } catch (error) { await stop(); throw error; }
  finally { clearTimeout(deadline); }
}
