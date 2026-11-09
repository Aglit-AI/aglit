import type * as Rtc from '@roamhq/wrtc';
import { resamplePcm16 } from './audio';

export type CodexVoicePeer = {
  readonly sdp: string;
  sendAudio(pcm: Buffer, sampleRate: number): void;
  sendEvent(event: unknown): void;
  close(): void;
};
export type CodexVoicePeerHandlers = {
  onPcm(pcm: Buffer, sampleRate: number): void;
  onMessage(message: string): void;
  onClose(): void;
};
export class VoicePeerUnavailable extends Error {
  readonly code = 'VOICE_PEER_UNAVAILABLE';
  constructor() { super('No WebRTC peer is installed, so the broker cannot answer a Codex audio offer for a translated voice provider.'); }
}

/** Node media adapter. Browser and mobile peers use the same authenticated offer.
 * The provider and Codex sideband never receive ICE credentials or microphone ownership. */
export async function answerNativeCodexOffer(sdp: string, handlers: CodexVoicePeerHandlers,
  options: { signal?: AbortSignal; iceServers?: RTCIceServer[]; rtcModulePath?: string } = {}): Promise<CodexVoicePeer> {
  if (typeof sdp !== 'string' || sdp.length > 65536 || !sdp.startsWith('v=0') || !/^m=audio /m.test(sdp))
    throw new Error('Invalid native call');
  if (options.signal?.aborted) throw new Error('Voice start was cancelled');
  let rtc: typeof Rtc;
  try { rtc = options.rtcModulePath ? require(options.rtcModulePath) : require('@roamhq/wrtc'); } catch { throw new VoicePeerUnavailable(); }
  const peer = new rtc.RTCPeerConnection({ iceServers: options.iceServers ?? [] });
  const source = new rtc.nonstandard.RTCAudioSource();
  const output = source.createTrack();
  const sinks: InstanceType<typeof rtc.nonstandard.RTCAudioSink>[] = [];
  const audio: Buffer[] = [];
  const events: string[] = [];
  let audioBytes = 0, eventBytes = 0, closed = false;
  let channel: RTCDataChannel | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let cancelGather: (() => void) | undefined;
  const close = () => {
    if (closed) return;
    closed = true; clearInterval(timer); cancelGather?.();
    options.signal?.removeEventListener('abort', close);
    for (const sink of sinks) sink.stop();
    output.stop(); channel?.close(); peer.close();
    audio.length = 0; events.length = 0; audioBytes = 0; eventBytes = 0;
    handlers.onClose();
  };
  options.signal?.addEventListener('abort', close, { once: true });
  peer.onconnectionstatechange = () => {
    if (['failed', 'closed'].includes(peer.connectionState)) close();
  };
  peer.ontrack = event => {
    if (closed || event.track.kind !== 'audio') return;
    const sink = new rtc.nonstandard.RTCAudioSink(event.track); sinks.push(sink);
    sink.ondata = (data: any) => {
      if (closed || data.bitsPerSample !== 16 || ![1, 2].includes(data.channelCount)) return;
      const samples = data.samples as Int16Array;
      const mono = Buffer.alloc(samples.length / data.channelCount * 2);
      for (let index = 0; index < mono.length / 2; index++) {
        const value = data.channelCount === 1 ? samples[index] : Math.round((samples[index * 2] + samples[index * 2 + 1]) / 2);
        mono.writeInt16LE(value, index * 2);
      }
      try { handlers.onPcm(mono, data.sampleRate); } catch { close(); }
    };
  };
  peer.ondatachannel = event => {
    if (closed || channel) { event.channel.close(); return; }
    channel = event.channel;
    channel.onmessage = message => {
      if (closed || typeof message.data !== 'string' || Buffer.byteLength(message.data) > 1024 * 1024) { close(); return; }
      try { handlers.onMessage(message.data); } catch { close(); }
    };
    channel.onclose = close;
    channel.onopen = () => {
      if (!channel || closed) return;
      for (const message of events.splice(0)) channel.send(message);
      eventBytes = 0;
    };
  };
  try {
    await peer.setRemoteDescription({ type: 'offer', sdp });
    peer.addTrack(output);
    await peer.setLocalDescription(await peer.createAnswer());
    if (peer.iceGatheringState !== 'complete') await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(deadline); peer.onicegatheringstatechange = null; cancelGather = undefined;
        error ? reject(error) : resolve();
      };
      const deadline = setTimeout(() => finish(new Error('Voice ICE gathering timed out')), 10000);
      cancelGather = () => finish(new Error('Voice start was cancelled'));
      peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') finish(); };
      if (closed) cancelGather();
      else if (peer.iceGatheringState === 'complete') finish();
    });
    if (closed || !peer.localDescription?.sdp) throw new Error('Voice start was cancelled');
    // WebRTC requires 10ms frames. Keep cadence through silence and bound delayed output.
    timer = setInterval(() => {
      if (closed) return;
      const frame = Buffer.alloc(960);
      let copied = 0;
      while (audio.length && copied < frame.length) {
        const chunk = audio[0], count = Math.min(chunk.length, frame.length - copied);
        chunk.copy(frame, copied, 0, count); copied += count; audioBytes -= count;
        if (count === chunk.length) audio.shift(); else audio[0] = chunk.subarray(count);
      }
      source.onData({ samples: new Int16Array(frame.buffer, frame.byteOffset, 480), sampleRate: 48000,
        bitsPerSample: 16, channelCount: 1, numberOfFrames: 480 });
    }, 10);
    timer.unref();
    return {
      sdp: peer.localDescription.sdp,
      sendAudio(pcm, rate) {
        if (closed) return;
        const resampled = resamplePcm16(pcm, rate, 48000);
        if (audioBytes + resampled.length > 2 * 1024 * 1024) { close(); return; }
        audio.push(resampled); audioBytes += resampled.length;
      },
      sendEvent(event) {
        if (closed) return;
        const raw = JSON.stringify(event), bytes = Buffer.byteLength(raw);
        if (bytes > 1024 * 1024) { close(); return; }
        if (channel?.readyState === 'open') {
          if (channel.bufferedAmount > 1024 * 1024) { close(); return; }
          channel.send(raw);
        } else {
          if (eventBytes + bytes > 1024 * 1024) { close(); return; }
          events.push(raw); eventBytes += bytes;
        }
      },
      close,
    };
  } catch (error) { close(); throw error; }
}
