import { RuntimeApiEndpoint } from '@aglit-ai/types';

import { registeredDeviceRuntime } from './registeredDeviceRuntime';
import { REGISTERED_DEVICE_FRAME_STARTUP_MS } from './live-stream/webRtcLiveStreamState';

import type { RegisteredDeviceCaptureTarget } from './registeredDeviceWebRtcCapture';

const FRAME_RETRY_DELAY_MS = 750;

type FramePayload = {
  registeredDeviceId?: string;
  pngBase64?: string;
};

const wait = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });

const decodeBase64 = (value: string): Uint8Array => {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};

const fetchRegisteredFrame = async (
  target: RegisteredDeviceCaptureTarget,
  signal: AbortSignal
): Promise<ImageBitmap> => {
  // Frames are JSON, so use the same authenticated IPC/tunnel API as signaling.
  // Raw HTTP is reserved for the continuous native video body.
  const payload = await registeredDeviceRuntime().requestEndpoint(
    RuntimeApiEndpoint.GET_REGISTERED_DEVICE_WEB_RTC_FRAME,
    {
      input: {
        sessionId: target.chatSessionId,
        webrtcSessionId: target.webrtcSessionId,
        employeeId: target.employeeId,
        deviceId: target.primaryLaptopDeviceId,
        registeredDeviceId: target.registeredDeviceId,
      },
      signal,
    }
  ) as FramePayload;
  if (
    payload.registeredDeviceId !== target.registeredDeviceId ||
    typeof payload.pngBase64 !== 'string' ||
    payload.pngBase64.length === 0
  ) {
    throw new Error('Registered device frame did not match the authorized target');
  }
  const bytes = decodeBase64(payload.pngBase64);
  const png = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
  return await createImageBitmap(new Blob([png], { type: 'image/png' }));
};

/**
 * Produces a WebRTC-compatible canvas track from authenticated exact-device
 * screenshots. This is a reliability fallback for a stalled native encoder;
 * every frame keeps the same signaling-session and registered-device scope.
 */
export async function createRegisteredFrameVideo(
  target: RegisteredDeviceCaptureTarget,
  controller: AbortController
): Promise<{ mediaStream: MediaStream; cleanup: () => void }> {
  console.info('[RegisteredDeviceCapture] Starting authenticated frame fallback');
  const startupSignal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(REGISTERED_DEVICE_FRAME_STARTUP_MS),
  ]);
  let firstFrame: ImageBitmap;
  try {
    firstFrame = await fetchRegisteredFrame(target, startupSignal);
  } catch (error) {
    // One fresh read can recover temporary native capture unavailability.
    // Authentication, assignment and target errors must reach the caller.
    const unavailable = (error as { status?: number } | null)?.status === 503 ||
      (error instanceof Error && /(?:^|: )HTTP 503: Registered screen capture unavailable$/.test(error.message));
    if (startupSignal.aborted || !unavailable) throw error;
    await wait(FRAME_RETRY_DELAY_MS, startupSignal);
    firstFrame = await fetchRegisteredFrame(target, startupSignal);
  }
  if (startupSignal.aborted) {
    firstFrame.close();
    throw startupSignal.reason;
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, firstFrame.width);
  canvas.height = Math.max(1, firstFrame.height);
  const context = canvas.getContext('2d', { alpha: false });
  if (!context || typeof canvas.captureStream !== 'function') {
    firstFrame.close();
    controller.abort();
    throw new Error('Registered device frame publishing is unavailable');
  }

  context.drawImage(firstFrame, 0, 0, canvas.width, canvas.height);
  console.info('[RegisteredDeviceCapture] Published first authenticated frame');
  firstFrame.close();

  let mediaStream = canvas.captureStream(0);
  let track = mediaStream.getVideoTracks()[0] as
    | (MediaStreamTrack & { requestFrame?: () => void })
    | undefined;
  if (!track?.requestFrame) {
    mediaStream = canvas.captureStream(2);
    track = mediaStream.getVideoTracks()[0] as typeof track;
  }
  if (!track) {
    controller.abort();
    throw new Error('Registered device frame publishing produced no video track');
  }
  track.contentHint = 'detail';
  track.requestFrame?.();

  const pump = async (): Promise<void> => {
    while (!controller.signal.aborted) {
      try {
        await wait(FRAME_RETRY_DELAY_MS, controller.signal);
        const frame = await fetchRegisteredFrame(target, controller.signal);
        if (frame.width !== canvas.width || frame.height !== canvas.height) {
          canvas.width = Math.max(1, frame.width);
          canvas.height = Math.max(1, frame.height);
        }
        context.drawImage(frame, 0, 0, canvas.width, canvas.height);
        frame.close();
        track?.requestFrame?.();
      } catch (error) {
        if (controller.signal.aborted) return;
        await wait(FRAME_RETRY_DELAY_MS, controller.signal).catch(() => undefined);
      }
    }
  };
  void pump();

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    controller.abort();
    track?.stop();
  };

  return { mediaStream, cleanup };
}
