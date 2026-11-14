export interface NativeScreenControlAudioChunk {
  format: 'pcm_f32le'; sampleRate: 48000; channels: 2; frames: number;
  data: string; sequence: number; timestampUs: number; droppedFrames: number;
}
export function decodeScreenControlAudioChunk(
  input: unknown, previous?: {sequence: number; timestampUs: number}
): {chunk: NativeScreenControlAudioChunk; samples: Float32Array} {
  const c = input as NativeScreenControlAudioChunk;
  if (!c || c.format !== 'pcm_f32le' || c.sampleRate !== 48000 || c.channels !== 2 ||
      !Number.isSafeInteger(c.frames) || c.frames < 0 || c.frames > 4800 ||
      typeof c.data !== 'string' || c.data.length > 51200 ||
      !Number.isSafeInteger(c.sequence) || c.sequence < 0 ||
      !Number.isSafeInteger(c.timestampUs) || c.timestampUs < 0 ||
      !Number.isSafeInteger(c.droppedFrames) || c.droppedFrames < 0 ||
      (previous && (c.sequence < previous.sequence || c.timestampUs < previous.timestampUs ||
        (c.frames > 0 && c.sequence === previous.sequence)))) {
    throw Error('Invalid Screen Control audio chunk');
  }
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(c.data))
    throw Error('Invalid Screen Control audio encoding');
  const raw = atob(c.data);
  if (raw.length !== c.frames * c.channels * 4) throw Error('Invalid Screen Control audio size');
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(c.frames * c.channels);
  for (let i = 0; i < samples.length; i++) {
    const value = view.getFloat32(i * 4, true);
    if (!Number.isFinite(value) || Math.abs(value) > 1) throw Error('Invalid Screen Control audio sample');
    samples[i] = value;
  }
  return {chunk:c, samples};
}

type AudioReply = {success?: boolean; error?: string; audioCaptureId?: string; audio?: unknown};
export async function createScreenControlAudioTrack(
  invoke: (channel: string, payload: Record<string, unknown>) => Promise<unknown>,
  target: Record<string, unknown>,
  onUnavailable: () => void
): Promise<{track: MediaStreamTrack; cleanup: () => void}> {
  if ((target.streamType ?? 'desktop') !== 'desktop')
    throw Error('Screen Control speaker audio supports display targets only');
  let captureId: string | undefined;
  let stopped = false;
  let previous: {sequence: number; timestampUs: number} | undefined;
  let context: AudioContext | undefined;
  let outputTrack: MediaStreamTrack | undefined;
  const sources = new Set<AudioBufferSourceNode>();
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    outputTrack?.stop();
    for (const source of sources) { try { source.stop(); } catch {} source.disconnect(); }
    sources.clear();
    if (context) { void context.close().catch(() => {}); }
    if (captureId) void invoke('remote-desktop:webrtc-capture-frame',
      {...target, operation:'audio-stop', audioCaptureId:captureId}).catch(() => {});
  };
  try {
    const started = await invoke('remote-desktop:webrtc-capture-frame', {...target, operation:'audio-start'}) as AudioReply;
    if (!started?.success || !started.audioCaptureId) throw Error(started?.error || 'Screen Control speaker audio unavailable');
    captureId = started.audioCaptureId;
    context = new AudioContext({sampleRate:48000});
    await context.resume();
    if (context.state !== 'running') throw Error('Screen Control audio context unavailable');
    const destination = context.createMediaStreamDestination();
    outputTrack = destination.stream.getAudioTracks()[0];
    if (!outputTrack) throw Error('Screen Control produced no audio track');
    let nextAt = context.currentTime + 0.03;
    const pull = async () => {
      const result = await invoke('remote-desktop:webrtc-capture-frame',
        {...target, operation:'audio-read', audioCaptureId:captureId}) as AudioReply;
      if (!result?.success) throw Error(result?.error || 'Screen Control audio read failed');
      const decoded = decodeScreenControlAudioChunk(result.audio, previous);
      if (decoded.chunk.frames > 0)
        previous = {sequence:decoded.chunk.sequence, timestampUs:decoded.chunk.timestampUs};
      if (stopped || !decoded.chunk.frames) return false;
      const buffer = context!.createBuffer(2, decoded.chunk.frames, 48000);
      for (let channel = 0; channel < 2; channel++) {
        const output = buffer.getChannelData(channel);
        for (let frame = 0; frame < output.length; frame++) output[frame] = decoded.samples[frame * 2 + channel];
      }
      if (sources.size >= 32) throw Error('Screen Control audio queue exceeded its bound');
      const source = context!.createBufferSource();
      source.buffer = buffer;
      source.connect(destination);
      sources.add(source);
      source.onended = () => {sources.delete(source); source.disconnect();};
      nextAt = Math.max(nextAt, context!.currentTime + 0.01);
      source.start(nextAt);
      nextAt += buffer.duration;
      return true;
    };
    // Successful native admission and context setup produce a valid silent track.
    // PCM arrives asynchronously; an authorized display may remain silent indefinitely.
    const track = outputTrack;
    const close = cleanup;
    void (async () => {
      try {
        while (!stopped) {
          if (context!.state !== 'running') throw Error('Screen Control audio context stopped');
          if (nextAt - context!.currentTime > 0.2) {
            await new Promise(resolve => window.setTimeout(resolve, 25));
            continue;
          }
          const hasSamples = await pull();
          if (!hasSamples) await new Promise(resolve => window.setTimeout(resolve, 25));
        }
      } catch {
        const reportFailure = !stopped;
        close();
        if (reportFailure) onUnavailable();
      }
    })();
    return {track, cleanup:close};
  } catch (error) { cleanup(); throw error; }
}
