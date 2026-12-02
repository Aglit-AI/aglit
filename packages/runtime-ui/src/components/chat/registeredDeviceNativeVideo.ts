/** Continuous native H.264 wire v1; see runtime-api.openapi.yaml. */
import {
  avcCFromSpsPps,
  findSpsPps,
  nalsToLengthPrefixed,
  splitAnnexBNals,
  withNoReorderVui,
} from './registeredDeviceNativeAnnexB';

const NATIVE_VIDEO_CAPTURE_FPS = 15;
const cursorFreeNativeVideoTracks = new WeakSet<MediaStreamTrack>();

export function isCursorFreeNativeVideoTrack(track: MediaStreamTrack): boolean {
  return cursorFreeNativeVideoTracks.has(track);
}
// Native capture (ScreenCaptureKit) sends nothing while the screen is static,
// so republish the last canvas picture. A sender attached after the first draw
// (the answer is built after capture is ready, and later viewers share it)
// then gets input at once, and Chromium can answer a viewer's PLI with a
// keyframe. requestFrame() emits nothing for an unchanged canvas, so each
// repeat redraws the canvas onto itself first. Without a frame for ~3 s the
// viewer requests a keyframe, and the next drag waits behind it.
const NATIVE_VIDEO_IDLE_REPEAT_MS = 250;

function createOutputTrack(
  width: number,
  height: number,
  fps: number
): {
  mediaStream: MediaStream;
  push: (frame: VideoFrame) => Promise<void>;
  refresh: () => void;
  stop: () => void;
} {
  // MediaStreamTrackGenerator is present in Electron but WebRTC does not
  // send those tracks. canvas.captureStream is the publisher that actually
  // produces RTP frames for the production viewer.
  // Size the canvas from the H.264 config, draw the first decoded frame, then
  // open captureStream. Capturing the initial fillRect leaves the sender on a
  // black 1180x2556 surface even after later drawImage calls.
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const context = canvas.getContext('2d', { alpha: false });
  if (!context || typeof canvas.captureStream !== 'function') {
    throw new Error('Continuous native video decoding is unavailable');
  }
  let stream: MediaStream | null = null;
  let track: (MediaStreamTrack & { requestFrame?: () => void }) | null = null;
  let lastPublishedAt = -Infinity;
  let lastRequestedAt = -Infinity;
  // Paced frames are held, never dropped: the capture source sends nothing on a
  // static screen, so a dropped frame could be the one showing a click or the
  // final position of a dragged window.
  let heldFrame: VideoFrame | null = null;
  let heldTimer: ReturnType<typeof setTimeout> | null = null;
  const releaseHeld = () => {
    if (heldTimer != null) clearTimeout(heldTimer);
    heldTimer = null;
    heldFrame?.close();
    heldFrame = null;
  };
  const publish = (frame: VideoFrame) => {
    context.drawImage(frame, 0, 0, canvas.width, canvas.height);
    ensureStream();
    track?.requestFrame?.();
    lastPublishedAt = lastRequestedAt = performance.now();
  };
  let idleRepeat: ReturnType<typeof setInterval> | null = null;
  // A sender can attach after the first canvas draw on a static desktop.
  const refresh = () => {
    if (track?.readyState !== 'live' || !track.requestFrame) return;
    context.drawImage(canvas, 0, 0);
    track.requestFrame();
    lastRequestedAt = performance.now();
  };
  const ensureStream = () => {
    if (stream) return stream;
    stream = canvas.captureStream(0);
    track = (stream.getVideoTracks()[0] ?? null) as typeof track;
    if (!track?.requestFrame) {
      stream = canvas.captureStream(fps);
      track = (stream.getVideoTracks()[0] ?? null) as typeof track;
    }
    if (track) track.contentHint = 'detail';
    if (track?.requestFrame && !idleRepeat) {
      idleRepeat = setInterval(() => {
        if (track?.readyState !== 'live') {
          if (idleRepeat) clearInterval(idleRepeat);
          idleRepeat = null;
          return;
        }
        const now = performance.now();
        if (now - lastRequestedAt < NATIVE_VIDEO_IDLE_REPEAT_MS - 1) return;
        refresh();
      }, NATIVE_VIDEO_IDLE_REPEAT_MS);
    }
    return stream;
  };
  return {
    get mediaStream() {
      return ensureStream();
    },
    push: async frame => {
      // requestFrame bypasses captureStream's frame-rate limit, so pace canvas
      // copies and WebRTC encoding to fps, publishing the newest frame per slot.
      const waitMs = lastPublishedAt + 1000 / fps - 1 - performance.now();
      if (waitMs <= 0) {
        releaseHeld();
        publish(frame);
        return;
      }
      heldFrame?.close();
      heldFrame = frame.clone();
      heldTimer ??= setTimeout(() => {
        heldTimer = null;
        const next = heldFrame;
        heldFrame = null;
        if (!next) return;
        try {
          publish(next);
        } finally {
          next.close();
        }
      }, waitMs);
    },
    refresh,
    stop: () => {
      releaseHeld();
      if (idleRepeat) clearInterval(idleRepeat);
      idleRepeat = null;
      track?.stop();
    },
  };
}

export async function createRegisteredNativeVideo(
  source: ReadableStream<Uint8Array>,
  abort: () => void,
  fps = NATIVE_VIDEO_CAPTURE_FPS
) {
  if (typeof VideoDecoder === 'undefined') {
    abort();
    throw new Error('Continuous native video decoding is unavailable');
  }
  const reader = source.getReader();
  let publisher: ReturnType<typeof createOutputTrack> | null = null;
  let stopped = false;
  let configured = false;
  let needsKey = true;
  let parameterSetsInDescription = false;
  let firstFrame = true;
  let videoCursorFree = false;
  let resolveReady!: (mediaStream: MediaStream) => void;
  let rejectReady!: (error: unknown) => void;
  const ready = new Promise<MediaStream>((resolve, reject) => {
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
    publisher?.stop();
  };
  const fail = (error: unknown) => {
    if (stopped) return;
    console.warn('[RegisteredDeviceCapture] Native decoder stopped', {
      name: error instanceof Error ? error.name : 'unknown',
      reason: error instanceof DOMException ? error.message.slice(0, 240) :
        error instanceof Error && /^(Native video|Native H\.264|Invalid native)/.test(error.message)
          ? error.message : 'unavailable',
      state: decoder.state,
      queued: decoder.state === 'closed' ? 0 : decoder.decodeQueueSize,
    });
    rejectReady(error);
    cleanup();
    publisher?.mediaStream.getVideoTracks()[0]?.dispatchEvent(new Event('ended'));
  };
  const decoder = new VideoDecoder({
    output: frame => {
      if (stopped || !publisher) {
        frame.close();
        return;
      }
      const currentPublisher = publisher;
      void currentPublisher
        .push(frame)
        .then(() => {
          if (firstFrame) {
            firstFrame = false;
            console.info('[RegisteredDeviceCapture] Decoded native H.264 frame', {
              width: frame.displayWidth, height: frame.displayHeight,
            });
          }
          clearTimeout(startupTimer);
          resolveReady(currentPublisher.mediaStream);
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
      if (kind === 6 && length === 0) continue; // Keep a quiet native display lease alive.
      if (kind === 1) {
        const config = JSON.parse(new TextDecoder().decode(payload)) as {
          codec?: string;
          codedWidth?: number;
          codedHeight?: number;
          videoCursorFree?: boolean;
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
        videoCursorFree = config.videoCursorFree === true;
        publisher ??= createOutputTrack(codedWidth, codedHeight, fps);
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
          // Declare that Baseline never reorders so the decoder outputs each
          // frame at once instead of holding ~5 frames (see withNoReorderVui).
          const noReorderSps = withNoReorderVui(sets.sps);
          parameterSetsInDescription = noReorderSps != null;
          const description = avcCFromSpsPps(noReorderSps ?? sets.sps, sets.pps);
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
        if (decoder.decodeQueueSize > 24) continue;
        const sampleNals = nals.filter(nal => {
          const type = nal[0] & 0x1f;
          // The rewritten SPS lives in the decoder description; an in-band
          // copy would restore the original reorder window.
          return type !== 9 && !(parameterSetsInDescription && (type === 7 || type === 8));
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
    const mediaStream = await ready;
    if (stopped) throw new Error('Native video stopped during startup');
    const videoTrack = mediaStream.getVideoTracks()[0];
    if (videoTrack && videoCursorFree) cursorFreeNativeVideoTracks.add(videoTrack);
    return { mediaStream, cleanup, refresh: () => publisher?.refresh() };
  } catch (error) {
    cleanup();
    throw error;
  }
}
