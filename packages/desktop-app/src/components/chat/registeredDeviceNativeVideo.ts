/** Continuous native H.264 wire v1; see runtime-api.openapi.yaml. */
type GeneratorTrack = MediaStreamTrack & { writable: WritableStream<VideoFrame> };

export async function createRegisteredNativeVideo(source: ReadableStream<Uint8Array>, abort: () => void) {
  const Generator = (globalThis as typeof globalThis & {
    MediaStreamTrackGenerator?: new (options: { kind: 'video' }) => GeneratorTrack;
  }).MediaStreamTrackGenerator;
  if (!Generator || typeof VideoDecoder === 'undefined') {
    abort();
    throw new Error('Continuous native video decoding is unavailable');
  }
  const track = new Generator({ kind: 'video' });
  track.contentHint = 'detail';
  const writer = track.writable.getWriter();
  const reader = source.getReader();
  let stopped = false;
  let writing = false;
  let configured = false;
  let needsKey = true;
  let resolveReady!: () => void;
  let rejectReady!: (error: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(startupTimer);
    abort();
    void reader.cancel().catch(() => undefined);
    if (decoder.state !== 'closed') decoder.close();
    void writer.abort().catch(() => undefined);
    track.stop();
  };
  const fail = (error: unknown) => {
    if (stopped) return;
    rejectReady(error);
    cleanup();
    // stop() does not emit ended. Notify the host so it releases signaling and
    // the viewer can reconnect instead of retaining a frozen native track.
    track.dispatchEvent(new Event('ended'));
  };
  const decoder = new VideoDecoder({
    output: frame => {
      // Bound decoded output without discarding encoded frame dependencies.
      if (stopped || writing) { frame.close(); return; }
      writing = true;
      void writer.write(frame).then(() => {
        clearTimeout(startupTimer);
        resolveReady();
      }, fail).finally(() => { writing = false; frame.close(); });
    },
    error: fail,
  });
  const startupTimer = setTimeout(() => fail(new Error('Native video produced no frame')), 30_000);
  let chunk: Uint8Array = new Uint8Array(0);
  let offset = 0;
  const readExact = async (length: number) => {
    const bytes = new Uint8Array(length);
    let written = 0;
    while (written < length) {
      if (stopped) throw new Error('Native video stopped');
      if (offset === chunk.length) {
        const next = await reader.read();
        if (next.done) throw new Error('Native video ended unexpectedly');
        chunk = next.value;
        offset = 0;
        if (!chunk.length) continue;
      }
      const count = Math.min(length - written, chunk.length - offset);
      bytes.set(chunk.subarray(offset, offset + count), written);
      written += count;
      offset += count;
    }
    return bytes;
  };
  const pump = async () => {
    while (!stopped) {
      const header = await readExact(16);
      const view = new DataView(header.buffer);
      const length = view.getUint32(0);
      const kind = view.getUint8(4);
      const timestamp = view.getBigUint64(8);
      if (length > 16 * 1024 * 1024 || view.getUint8(5) !== 1 || view.getUint16(6) !== 0 ||
          timestamp > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid native video packet');
      const payload = await readExact(length);
      if (kind === 1) {
        const config = JSON.parse(new TextDecoder().decode(payload)) as VideoDecoderConfig;
        const { codec, codedWidth, codedHeight } = config;
        if (!/^avc1\.[0-9a-f]{6}$/i.test(codec) || !codedWidth || !codedHeight ||
            !Number.isInteger(codedWidth) || !Number.isInteger(codedHeight) ||
            codedWidth < 1 || codedHeight < 1 || codedWidth > 8192 || codedHeight > 8192) {
          throw new Error('Invalid native video configuration');
        }
        if (configured) await decoder.flush();
        const exactConfig = { codec, codedWidth, codedHeight, optimizeForLatency: true };
        const support = await VideoDecoder.isConfigSupported(exactConfig);
        if (!support.supported) throw new Error('Native H.264 configuration is unsupported');
        if (stopped) return;
        decoder.configure(exactConfig);
        configured = true;
        needsKey = true;
      } else if (kind === 2 || kind === 3) {
        if (!configured || !length || (needsKey && kind !== 2)) throw new Error('Native video keyframe required');
        if (decoder.decodeQueueSize > 8) throw new Error('Native video decoder cannot keep up');
        decoder.decode(new EncodedVideoChunk({
          type: kind === 2 ? 'key' : 'delta', timestamp: Number(timestamp), data: payload,
        }));
        needsKey = false;
      } else {
        // Native error contents can include private paths; keep them in host logs.
        throw new Error(kind === 4 && !length ? 'Native video ended' : 'Native video source failed');
      }
    }
  };
  void pump().catch(fail);
  try {
    await ready;
    if (stopped) throw new Error('Native video stopped during startup');
    return { mediaStream: new MediaStream([track]), cleanup };
  } catch (error) { cleanup(); throw error; }
}
