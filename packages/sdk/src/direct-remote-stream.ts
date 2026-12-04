import {
  createRuntimeApiClient,
  RuntimeApiEndpoint,
  type RuntimeApiEndpointType,
  type RuntimeApiInput,
} from '@aglit-ai/types/generated/runtime-api-types';
import type { FetchLike } from './http';
import type { RemoteStreamBinding, RemoteStreamConnection, RemoteStreamTransport } from './remote-stream';

export type DirectRemoteStreamOptions = {
  baseUrl: string;
  /** Existing authenticated encrypted runtime fetch. Plain site-cookie fetch is insufficient. */
  runtimeFetch: FetchLike;
  captureSpeakerAudio?: boolean;
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/**
 * Direct endpoint-to-endpoint DTLS media through ICE/TURN, using the same
 * generated runtime contract and input channels as the Aglit app. No SFU,
 * provider playback URL, raw device token, or alternate authorization path.
 */
export function createDirectRemoteStreamTransport(
  source: RemoteStreamBinding,
  options: DirectRemoteStreamOptions
): RemoteStreamTransport {
  for (const value of [source.employeeId, source.deviceId, source.sessionId, source.streamId]) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('An exact authorized stream binding is required');
  }
  const targetKeys = source.target.streamType === 'app' ? ['streamType', 'appId', 'windowId'] : ['streamType', 'displayId'];
  if (Object.keys(source.target).some(key => !targetKeys.includes(key))) throw new Error('Unknown stream target field');
  if (source.target.streamType === 'app') {
    if (!source.target.appId?.trim() || !source.target.windowId?.trim()) throw new Error('An exact app/window target is required');
  } else if (source.target.streamType !== 'desktop' || !Number.isSafeInteger(source.target.displayId) || source.target.displayId < 1) {
    throw new Error('An exact display target is required');
  }
  const binding = Object.freeze({ ...source, target: Object.freeze({ ...source.target }) });
  const client = createRuntimeApiClient({ baseUrl: options.baseUrl, context: 'remote' });
  return {
    binding,
    async connect(handlers, signal) {
      if (signal.aborted) throw new DOMException('Stream cancelled', 'AbortError');
      let peer: RTCPeerConnection | null = null;
      let reliable: RTCDataChannel | null = null;
      let volatile: RTCDataChannel | null = null;
      let webrtcSessionId: string | null = null;
      let chatSessionId = binding.sessionId;
      let employeeId = binding.employeeId;
      let closed = false;
      let control = false;
      let sequence = 0;
      let heldKeyCapability: RemoteStreamConnection['heldKeys'];
      const heldKeys = new Map<string, Extract<import('./remote-stream').RemoteStreamInput, { type: 'key' }>>();
      let transmitInput: NonNullable<RemoteStreamConnection['sendInput']> = () => { throw new Error('Remote input is unavailable'); };
      let closePromise: Promise<void> | null = null;
      let since = 0;
      let handshakeTimer: ReturnType<typeof setTimeout> | null = null;
      let resolveConnected: () => void = () => undefined;
      let rejectConnected: (error: unknown) => void = () => undefined;
      const connected = new Promise<void>((resolve, reject) => {
        resolveConnected = resolve;
        rejectConnected = reject;
      });
      void connected.catch(() => undefined);
      const lifetime = new AbortController();
      const within = async <T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> => {
        if (lifetime.signal.aborted) throw new DOMException('Stream cancelled', 'AbortError');
        let timer: ReturnType<typeof setTimeout> | undefined;
        let cancel: () => void = () => undefined;
        try {
          return await Promise.race([
            operation,
            new Promise<T>((_resolve, reject) => {
              cancel = () => reject(new DOMException('Stream cancelled', 'AbortError'));
              lifetime.signal.addEventListener('abort', cancel, { once: true });
              timer = setTimeout(() => reject(new Error(message)), timeoutMs);
            }),
          ]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
          lifetime.signal.removeEventListener('abort', cancel);
        }
      };
      const request = async <K extends RuntimeApiEndpointType>(
        endpoint: K, input: RuntimeApiInput<K>, cleanup = false, retainResponse = false
      ): Promise<Record<string, unknown>> => {
        const prepared = client.prepare(endpoint, input, { query: { deviceId: binding.deviceId } });
        const controller = new AbortController();
        const cancel = () => controller.abort();
        if (!cleanup && !retainResponse) {
          lifetime.signal.addEventListener('abort', cancel, { once: true });
          if (lifetime.signal.aborted) controller.abort();
        }
        const timer = setTimeout(cancel, cleanup ? 5_000 : 35_000);
        try {
          const response = await options.runtimeFetch(prepared.url, {
            method: prepared.method,
            headers: { Accept: 'application/json', ...(prepared.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
            ...(prepared.body === undefined ? {} : { body: JSON.stringify(prepared.body) }),
          });
          if (!response.ok) throw Object.assign(new Error(`Remote stream request failed (${response.status})`), { status: response.status });
          return record(await response.json());
        } finally {
          clearTimeout(timer);
          lifetime.signal.removeEventListener('abort', cancel);
        }
      };
      const sessionInput = () => ({ sessionId: chatSessionId, webrtcSessionId: webrtcSessionId!, employeeId });
      const close = (): Promise<void> => {
        if (closePromise) return closePromise;
        let resolveClose: () => void = () => undefined;
        let rejectClose: (error: unknown) => void = () => undefined;
        // Publish cleanup ownership before callbacks can destroy this surface
        // and re-enter close from the same native disconnect notification.
        closePromise = new Promise<void>((resolve, reject) => { resolveClose = resolve; rejectClose = reject; });
        // Stop every recorded native hold before revoking local control or
        // deleting its signaling lease. Native expiry covers a vanished peer.
        for (const input of [...heldKeys.values()]) {
          if (input.keyEvent === 'down') {
            try { transmitInput({ type: 'key', key: input.key, keyEvent: 'up', keyHoldId: input.keyHoldId, modifiers: input.modifiers }); } catch { /* Exact native lease expires independently. */ }
          }
        }
        heldKeys.clear();
        closed = true;
        rejectConnected(new DOMException('Stream closed', 'AbortError'));
        if (handshakeTimer != null) clearTimeout(handshakeTimer);
        control = false;
        lifetime.abort();
        signal.removeEventListener('abort', onAbort);
        handlers.onInputStateChange(false);
        handlers.onControlChange({ hasControl: false });
        handlers.onStream(null);
        handlers.onStateChange('closed');
        void (async () => {
          // Let complete gestures already queued on SCTP leave before destroying
          // the peer. No gesture relies on a later viewer release packet.
          if (reliable && reliable.readyState !== 'closed') {
            const channel = reliable;
            await new Promise<void>(resolve => {
              const finish = () => {
                clearTimeout(timer);
                channel.removeEventListener('close', finish);
                resolve();
              };
              const timer = setTimeout(finish, 1_000);
              channel.addEventListener('close', finish, { once: true });
              channel.close();
            });
          }
          volatile?.close();
          peer?.close();
          if (webrtcSessionId) await request(
            RuntimeApiEndpoint.DELETE_REMOTE_DESKTOP_WEB_RTC_SESSION, sessionInput(), true
          );
        })().then(resolveClose, rejectClose);
        return closePromise;
      };
      const onAbort = () => { void close().catch(handlers.onError); };
      const fail = (error: unknown) => {
        if (closed) return;
        rejectConnected(error);
        handlers.onError(error);
        void close().catch(handlers.onError);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      handlers.onStateChange('connecting');
      try {
        // Bound the complete startup, including browser SDP promises that can
        // remain pending before any signaling poll has started.
        handshakeTimer = setTimeout(() => fail(new Error('Remote stream handshake timed out')), 60_000);
        const created = await request(RuntimeApiEndpoint.CREATE_REMOTE_DESKTOP_WEB_RTC_SESSION, {
          sessionId: binding.sessionId, employeeId: binding.employeeId, deviceId: binding.deviceId,
          streamId: binding.streamId, ...binding.target,
          captureSpeakerAudio: options.captureSpeakerAudio === true,
          sendViewerMicrophoneAudio: false,
        }, false, true);
        if (typeof created.sessionId !== 'string' || !created.sessionId.trim()) throw new Error('Remote stream returned no viewer session');
        webrtcSessionId = created.sessionId;
        if (typeof created.chatSessionId === 'string' && created.chatSessionId.trim()) chatSessionId = created.chatSessionId;
        if (typeof created.employeeId === 'string' && created.employeeId.trim()) employeeId = created.employeeId;
        if (chatSessionId !== binding.sessionId || employeeId !== binding.employeeId) {
          throw new Error('Remote stream returned a different owner binding');
        }
        if (closed) {
          // The create response can race cancellation. Delete the exact returned lease.
          await request(RuntimeApiEndpoint.DELETE_REMOTE_DESKTOP_WEB_RTC_SESSION, sessionInput(), true);
          throw new DOMException('Stream cancelled', 'AbortError');
        }
        if (created.fanout != null || created.fanoutOnly === true) throw new Error('Authenticated direct WebRTC media is required');
        const held = record(record(created.appInputCapabilities).heldKeys);
        if (binding.target.streamType === 'app' && held.version === 1 && held.leaseTimeoutMs === 2000 &&
            held.renewIntervalMs === 250 && held.exclusiveViewer === true) {
          heldKeyCapability = { leaseTimeoutMs: 2000, renewIntervalMs: 250 };
        }
        if (!Array.isArray(created.iceServers)) throw new Error('Remote stream returned no ICE configuration');
        const stunServers = created.iceServers.flatMap(server => {
          const { urls } = record(server);
          const stunUrls = (Array.isArray(urls) ? urls : [urls])
            .filter((url): url is string => typeof url === 'string')
            .map(url => url.trim())
            .filter(url => /^stuns?:/i.test(url));
          return stunUrls.length ? [{ urls: stunUrls }] : [];
        });
        peer = new RTCPeerConnection({
          bundlePolicy: 'max-bundle',
          iceServers: stunServers.length || !created.iceServers.length
            ? stunServers
            : [{ urls: 'stun:stun.l.google.com:19302' }],
        });
        const currentPeer = peer;
        if (!webrtcSessionId.startsWith('rdw-watch-')) {
          reliable = peer.createDataChannel('aglit-input-reliable', { ordered: true });
          volatile = peer.createDataChannel('aglit-input-volatile', { ordered: false, maxRetransmits: 0 });
          reliable.onopen = () => handlers.onInputStateChange(binding.target.streamType === 'app');
          reliable.onclose = () => {
            control = false;
            handlers.onInputStateChange(false);
            handlers.onControlChange({ hasControl: false });
          };
          reliable.onerror = fail;
          reliable.onmessage = event => {
            if (typeof event.data !== 'string' || event.data.length > 1024) return;
            try {
              if (record(JSON.parse(event.data)).type === 'aglit-app-input-unavailable') fail(new Error('Remote app input ownership is unavailable'));
            } catch { /* Unknown host messages cannot grant control. */ }
          };
        }
        const media = new MediaStream();
        let streamReady = false;
        const checkReady = () => {
          if (closed || streamReady || currentPeer.connectionState !== 'connected' || !media.getVideoTracks().length) return;
          streamReady = true;
          if (handshakeTimer != null) clearTimeout(handshakeTimer);
          handlers.onStateChange('connected');
          resolveConnected();
        };
        peer.addEventListener('track', event => {
          if (closed) return;
          media.addTrack(event.track);
          if (event.track.kind === 'video') event.track.addEventListener('ended', () => fail(new Error('Remote video ended')), { once: true });
          handlers.onStream(media);
          checkReady();
        });
        peer.addEventListener('connectionstatechange', () => {
          if (closed) return;
          checkReady();
          if (currentPeer.connectionState === 'failed' || currentPeer.connectionState === 'closed') fail(new Error('Remote peer disconnected'));
        });
        let offerSubmitted = false;
        const localCandidates: RTCIceCandidateInit[] = [];
        const submitCandidate = (candidate: RTCIceCandidateInit) => request(
          RuntimeApiEndpoint.ADD_REMOTE_DESKTOP_WEB_RTC_ICE_CANDIDATE,
          { ...sessionInput(), from: 'viewer', candidate }
        );
        peer.onicecandidate = event => {
          if (closed || !event.candidate) return;
          const candidate = event.candidate.toJSON();
          if (offerSubmitted) void submitCandidate(candidate).catch(fail);
          else localCandidates.push(candidate);
        };
        peer.addTransceiver('video', { direction: 'recvonly' });
        if (options.captureSpeakerAudio) peer.addTransceiver('audio', { direction: 'recvonly' });
        const offer = await within(peer.createOffer(), 8_000, 'Remote stream offer timed out');
        const localDescription = peer.setLocalDescription(offer);
        // Match the web/mobile viewer: some browsers expose usable local SDP
        // before setLocalDescription settles. Do not wait forever for that promise.
        let localDescriptionPoll: ReturnType<typeof setInterval> | undefined;
        try {
          await within(new Promise<void>((resolve, reject) => {
            const check = () => { if (currentPeer.localDescription?.sdp) resolve(); };
            localDescriptionPoll = setInterval(check, 25);
            localDescription.then(() => {
              if (currentPeer.localDescription?.sdp) resolve();
              else reject(new Error('Remote stream local description is empty'));
            }, error => {
              if (currentPeer.localDescription?.sdp) resolve();
              else reject(error);
            });
            check();
          }), 2_000, 'Remote stream local description timed out');
        } finally {
          if (localDescriptionPoll !== undefined) clearInterval(localDescriptionPoll);
        }
        const offerSdp = currentPeer.localDescription?.sdp;
        if (!offerSdp) throw new Error('Remote stream offer is empty');
        await request(RuntimeApiEndpoint.SET_REMOTE_DESKTOP_WEB_RTC_OFFER, {
          ...sessionInput(), from: 'viewer', sdp: offerSdp,
        });
        offerSubmitted = true;
        await Promise.all(localCandidates.map(submitCandidate));
        const pendingCandidates: RTCIceCandidateInit[] = [];
        const seenCandidates = new Set<string>();
        const poll = async () => {
          while (!closed) {
            const payload = await request(RuntimeApiEndpoint.GET_REMOTE_DESKTOP_WEB_RTC_EVENTS, {
              ...sessionInput(), role: 'viewer', since, waitMs: 25_000,
            });
            if (closed) return;
            const events = Array.isArray(payload.events) ? payload.events : [];
            if (events.length > 512) throw new Error('Remote stream signaling batch is too large');
            for (const item of events) {
              const event = record(item);
              const data = record(event.payload);
              if (typeof event.timestamp === 'number' && Number.isFinite(event.timestamp)) since = Math.max(since, event.timestamp);
              if (event.type === 'answer' && typeof data.sdp === 'string' && !currentPeer.currentRemoteDescription) {
                await currentPeer.setRemoteDescription({ type: 'answer', sdp: data.sdp.replace(/^a=max-message-size:.*(?:\r?\n)?/gm, '') });
                for (const candidate of pendingCandidates.splice(0)) await currentPeer.addIceCandidate(candidate);
              } else if (event.type === 'ice' && data.candidate) {
                const candidate = record(data.candidate) as RTCIceCandidateInit;
                const key = JSON.stringify(candidate);
                if (seenCandidates.has(key)) continue;
                if (seenCandidates.size >= 256) throw new Error('Remote stream has too many ICE candidates');
                seenCandidates.add(key);
                if (currentPeer.currentRemoteDescription) await currentPeer.addIceCandidate(candidate);
                else pendingCandidates.push(candidate);
              } else if (event.type === 'error') {
                throw new Error(typeof data.message === 'string' ? data.message : 'Remote capture failed');
              }
            }
            // Older runtimes can return an immediate empty snapshot rather than
            // hold the poll. Keep that compatibility path bounded.
            if (!events.length && !closed) await new Promise(resolve => setTimeout(resolve, 200));
          }
        };
        void poll().catch(fail);
        const connection: RemoteStreamConnection = {
          ...(heldKeyCapability ? { heldKeys: heldKeyCapability } : {}),
          requestControl() {
            if (binding.target.streamType === 'desktop') throw new Error('Desktop streams are view-only');
            if (closed || reliable?.readyState !== 'open') return;
            // The direct peer is already admitted by runtime authorization. This
            // explicit gesture enables this surface's input; it grants no new access.
            control = true;
            handlers.onControlChange({ hasControl: true });
          },
          sendInput(input) {
            if (binding.target.streamType === 'desktop') throw new Error('Desktop streams are view-only');
            if (closed || !control || reliable?.readyState !== 'open') throw new Error('Remote input is unavailable');
            const fields = input.type === 'key' ? ['type', 'key', 'keyEvent', 'keyHoldId', 'keyHoldRenew', 'modifiers']
              : input.type === 'drag' ? ['type', 'fromX', 'fromY', 'toX', 'toY', 'coordinateSystem']
                : ['type', 'x', 'y', 'coordinateSystem', 'clickType'];
            if (Object.keys(input).some(key => !fields.includes(key))) throw new Error('Unknown remote input field');
            if (input.type === 'key') {
              if (!input.key?.trim()) throw new Error('A remote key is required');
              if (input.keyEvent === 'press') {
                if (input.keyHoldId !== undefined || input.keyHoldRenew !== undefined) throw new Error('Complete key presses cannot carry a hold identity');
              } else {
                if (!heldKeyCapability || !['down', 'up'].includes(input.keyEvent) ||
                    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(input.keyHoldId) || !/^[a-z0-9]{1,24}$/i.test(input.key)) {
                  throw new Error('This runtime does not support this exact app key hold');
                }
                const previous = heldKeys.get(input.keyHoldId);
                if (input.keyEvent === 'up' && !previous) return;
                if (input.keyHoldRenew !== undefined && (input.keyEvent !== 'down' || input.keyHoldRenew !== true || !previous)) {
                  throw new Error('An app key renewal requires an existing hold');
                }
                if (previous && previous.key !== input.key) throw new Error('App key hold identity changed');
                if (!previous && heldKeys.size >= 32) throw new Error('Too many simultaneous app keys');
              }
            } else {
              if (input.coordinateSystem !== 'window') throw new Error('Remote input coordinate scope changed');
              const points = input.type === 'drag' ? [input.fromX, input.fromY, input.toX, input.toY] : [input.x, input.y];
              if (!['move', 'click', 'drag'].includes(input.type) || points.some(point => !Number.isFinite(point) || point < 0)) {
                throw new Error('Only complete remote pointer gestures are supported');
              }
            }
            const channel = input.type === 'move' ? volatile : reliable;
            if (!channel || channel.readyState !== 'open') throw new Error('Remote input channel is unavailable');
            if (channel.bufferedAmount > 256 * 1024) throw new Error('Remote input is congested');
            const seq = ++sequence;
            const sentAt = Date.now();
            channel.send(JSON.stringify({
              ...input, seq, sentAt, clientSentAtEpochMs: sentAt,
              inputDebugId: `site-${sentAt.toString(36)}-${seq}`,
              target: {
                ...binding.target, deviceId: binding.deviceId, chatSessionId,
                streamId: binding.streamId, webrtcSessionId,
              },
            }));
            if (input.type === 'key' && input.keyEvent !== 'press') {
              if (input.keyEvent === 'up') heldKeys.delete(input.keyHoldId);
              else if (!input.keyHoldRenew) heldKeys.set(input.keyHoldId, input);
            }
          },
          close,
        };
        transmitInput = connection.sendInput!;
        await connected;
        return connection;
      } catch (error) {
        await close().catch(handlers.onError);
        throw error;
      }
    },
  };
}
