import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import { registeredDeviceRuntime } from './registeredDeviceRuntime';
import { createRegisteredFrameVideo } from './registeredDeviceFrameVideo';
import { createRegisteredNativeVideo } from './registeredDeviceNativeVideo';

export interface RegisteredDeviceCaptureTarget {
  registeredDeviceId: string;
  primaryLaptopDeviceId: string;
  agentId: string;
  chatSessionId: string;
  webrtcSessionId: string;
}

type RegisteredCaptureWinner = {
  source: 'native' | 'frame';
  capture: { mediaStream: MediaStream; cleanup: () => void };
};

const firstSuccessful = <T>(promises: Promise<T>[]): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    let failures = 0;
    const reasons: string[] = [];
    for (const [index, promise] of promises.entries()) {
      promise.then(resolve, error => {
        failures += 1;
        const status = error?.status ?? /\bHTTP[ :]+([45][0-9]{2})\b/.exec(String(error?.message))?.[1];
        reasons[index] = /^[45][0-9]{2}$/.test(String(status)) ? `HTTP ${status}` :
          ['AbortError','TimeoutError','NotAllowedError','InvalidStateError','TypeError'].includes(error?.name) ? error.name : 'unavailable';
        if (failures === promises.length)
          reject(new Error(`Registered capture failed (native: ${reasons[0]}; frame: ${reasons[1]})`));
      });
    }
  });

/** Capture through the existing authenticated runtime client; private transport
 * addresses and native USB identifiers never enter the publisher renderer.
 */
export async function createRegisteredDeviceWebRtcCapture(target: RegisteredDeviceCaptureTarget) {
  if (Object.values(target).some(value => typeof value !== 'string' || !value.trim())) {
    throw new Error('Registered capture requires an exact authorized signaling target');
  }
  const nativeController = new AbortController();
  const frameController = new AbortController();
  const prepared = createRuntimeApiClient().prepare(
    RuntimeApiEndpoint.GET_REGISTERED_DEVICE_WEB_RTC_VIDEO,
    {
      sessionId: target.chatSessionId,
      webrtcSessionId: target.webrtcSessionId,
      agentId: target.agentId,
      deviceId: target.primaryLaptopDeviceId,
      registeredDeviceId: target.registeredDeviceId,
    }
  );
  // Race the native H.264 stream with the exact-device authenticated frame
  // endpoint. Native video remains the fast path, while a capture helper that
  // accepts the connection but emits no bytes can no longer leave the WebRTC stage blank.
  const nativeCapture = (async () => {
    const startupTimer = setTimeout(() => nativeController.abort(), 30_000);
    try {
      const response = await registeredDeviceRuntime().fetchRaw(
        prepared.method,
        prepared.path,
        prepared.body,
        {
          sessionId: target.chatSessionId,
          signal: nativeController.signal,
          cache: 'no-store',
        }
      );
      if (
        !response.ok ||
        !response.body ||
        !response.headers.get('content-type')?.startsWith('application/octet-stream')
      ) {
        throw Object.assign(new Error('Continuous registered device video is unavailable'), { status: response.status });
      }
      return await createRegisteredNativeVideo(response.body, () => nativeController.abort());
    } finally {
      clearTimeout(startupTimer);
    }
  })();
  const frameCapture = createRegisteredFrameVideo(target, frameController);

  try {
    const winner = await firstSuccessful<RegisteredCaptureWinner>([
      nativeCapture.then(capture => ({ source: 'native' as const, capture })),
      frameCapture.then(capture => ({ source: 'frame' as const, capture })),
    ]);
    console.info(`[RegisteredDeviceCapture] Selected ${winner.source} source`);
    if (winner.source === 'native') {
      frameController.abort();
      void frameCapture.then(capture => capture.cleanup()).catch(() => undefined);
    } else {
      nativeController.abort();
      void nativeCapture.then(capture => capture.cleanup()).catch(() => undefined);
    }
    return {
      mediaStream: winner.capture.mediaStream,
      cleanup: () => {
        nativeController.abort();
        frameController.abort();
        winner.capture.cleanup();
      },
    };
  } catch (error) {
    nativeController.abort();
    frameController.abort();
    throw error;
  }
}
