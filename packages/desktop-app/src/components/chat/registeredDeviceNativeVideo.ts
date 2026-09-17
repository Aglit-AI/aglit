/** Continuous native H.264 wire v1; see runtime-api.openapi.yaml. */
import {
  avcCFromSpsPps,
  findSpsPps,
  nalsToLengthPrefixed,
  splitAnnexBNals,
} from './registeredDeviceNativeAnnexB';

type GeneratorTrack = MediaStreamTrack & { writable: WritableStream<VideoFrame> };

function createOutputTrack(): {
  mediaStream: MediaStream;
  push: (frame: VideoFrame) => Promise<void>;
  stop: () => void;
} {
  const Generator = (
    globalThis as typeof globalThis & {
      MediaStreamTrackGenerator?: new (options: { kind: 'video' }) => GeneratorTrack;
    }
  ).MediaStreamTrackGenerator;
  if (Generator) {
    const track = new Generator({ kind: 'video' });
    track.contentHint = 'detail';
    const writer = track.writable.getWriter();
    return {
      mediaStream: new MediaStream([track]),
      push: frame => writer.write(frame),
      stop: () => {
        void writer.abort().catch(() => undefined);
        track.stop();
      },
    };
  }
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false, desynchronized: true });
  if (!context || typeof canvas.captureStream !== 'function') {
    throw new Error('Continuous native video decoding is unavailable');
  }
  const stream = canvas.captureStream(0);
  const [track] = stream.getVideoTracks();
  if (track) track.contentHint = 'detail';
  return {
    mediaStream: stream,
    push: async frame => {
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth;
        canvas.height = frame.displayHeight;
      }
      context.drawImage(frame, 0, 0);
      const requestFrame = (track as MediaStreamTrack & { requestFrame?: () => void }).requestFrame;
      requestFrame?.call(track);
    },
    stop: () => {
      track?.stop();
    },
  };
}

export async function createRegisteredNativeVideo(
  source: ReadableStream<Uint8Array>,
  abort: () => void
) {
  if (typeof VideoDecoder === 'undefined') {
    abort();
    throw new Error('Continuous native video decoding is unavailable');
  }
  const output = createOutputTrack();
  const reader = source.getReader();
  let stopped = false;
  let configured = false;
  let needsKey = true;
  let resolveReady!: () => void;
  let rejectReady!: (error: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(startupTimer);
    abort();
    void reader.cancel().catch(() => undefined);
    if (decoder.state !== 'closed') decoder.close();
    output.stop();
  };
  const fail = (error: unknown) => {
    if (stopped) return;
    rejectReady(error);
    cleanup();
    output.mediaStream.getVideoTracks()[0]?.dispatchEvent(new Event('ended'));
  };
  const decoder = new VideoDecoder({
    output: frame => {
      if (stopped) {
        frame.close();
        return;
      }
      void output
        .push(frame)
        .then(() => {
          clearTimeout(startupTimer);
          resolveReady();
        }, fail)
        .finally(() => frame.close());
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
    let codedWidth = 0;
    let codedHeight = 0;
    while (!stopped) {
      const header = await readExact(16);
      const view = new DataView(header.buffer);
      const length = view.getUint32(0);
      const kind = view.getUint8(4);
      const timestamp = view.getBigUint64(8);
      if (
        length > 16 * 1024 * 1024 ||
        view.getUint8(5) !== 1 ||
        view.getUint16(6) !== 0 ||
        timestamp > BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        throw new Error('Invalid native video packet');
      }
      const payload = await readExact(length);
      if (kind === 1) {
        const config = JSON.parse(new TextDecoder().decode(payload)) as {
          codec?: string;
          codedWidth?: number;
          codedHeight?: number;
        };
        const { codec } = config;
        if (
          !codec ||
          !/^avc1\.[0-9a-f]{6}$/i.test(codec) ||
          !config.codedWidth ||
          !config.codedHeight ||
          !Number.isInteger(config.codedWidth) ||
          !Number.isInteger(config.codedHeight) ||
          config.codedWidth < 1 ||
          config.codedHeight < 1 ||
          config.codedWidth > 8192 ||
          config.codedHeight > 8192
        ) {
          throw new Error('Invalid native video configuration');
        }
        codedWidth = config.codedWidth;
        codedHeight = config.codedHeight;
        needsKey = true;
      } else if (kind === 2 || kind === 3) {
        if (!codedWidth || !codedHeight || !length || (needsKey && kind !== 2)) {
          throw new Error('Native video keyframe required');
        }
        const nals = splitAnnexBNals(payload);
        if (!nals.length) throw new Error('Native video access unit was empty');
        if (kind === 2) {
          const sets = findSpsPps(nals);
          if (!sets) throw new Error('Native video keyframe omitted SPS/PPS');
          const description = avcCFromSpsPps(sets.sps, sets.pps);
          const exactConfig = {
            codec: `avc1.${Array.from(sets.sps.subarray(1, 4))
              .map(value => value.toString(16).padStart(2, '0'))
              .join('')}`,
            codedWidth,
            codedHeight,
            description,
            optimizeForLatency: true,
          };
          const support = await VideoDecoder.isConfigSupported(exactConfig);
          if (!support.supported) throw new Error('Native H.264 configuration is unsupported');
          if (stopped) return;
          if (configured) await decoder.flush();
          decoder.configure(exactConfig);
          configured = true;
        }
        if (!configured) throw new Error('Native video keyframe required');
        if (decoder.decodeQueueSize > 8) throw new Error('Native video decoder cannot keep up');
        const sampleNals = nals.filter(nal => {
          const type = nal[0] & 0x1f;
          return type !== 9;
        });
        decoder.decode(
          new EncodedVideoChunk({
            type: kind === 2 ? 'key' : 'delta',
            timestamp: Number(timestamp),
            data: nalsToLengthPrefixed(sampleNals),
          })
        );
        needsKey = false;
      } else {
        throw new Error(
          kind === 4 && !length ? 'Native video ended' : 'Native video source failed'
        );
      }
    }
  };
  void pump().catch(fail);
  try {
    await ready;
    if (stopped) throw new Error('Native video stopped during startup');
    return { mediaStream: output.mediaStream, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
