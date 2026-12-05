import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import { registeredDeviceRuntime } from './registeredDeviceRuntime';
import { createRegisteredFrameVideo } from './registeredDeviceFrameVideo';
import { createRegisteredNativeVideo } from './registeredDeviceNativeVideo';
import { REGISTERED_DEVICE_NATIVE_VIDEO_STARTUP_MS } from './live-stream/webRtcLiveStreamState';

export interface RegisteredDeviceCaptureTarget {
  registeredDeviceId: string;
  primaryLaptopDeviceId: string;
  employeeId: string;
  chatSessionId: string;
  webrtcSessionId: string;
}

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
      employeeId: target.employeeId,
      deviceId: target.primaryLaptopDeviceId,
      registeredDeviceId: target.registeredDeviceId,
    }
  );
  // Give native H.264 its bounded startup window. Racing a cached screenshot
  // against it aborted healthy USB capture before the first decoded frame.
  const nativeCapture = (async () => {
    const startupTimer = setTimeout(
      () => nativeController.abort(), REGISTERED_DEVICE_NATIVE_VIDEO_STARTUP_MS
    );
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
  try {
    let capture: { mediaStream: MediaStream; cleanup: () => void };
    try {
      capture = await nativeCapture;
      console.info('[RegisteredDeviceCapture] Selected native H.264 source');
    } catch (error) {
      nativeController.abort();
      // Browser decoder errors and our fixed capture errors contain no device
      // content or transport credentials. Keep other runtime errors closed.
      const reason = error instanceof DOMException ? error.name :
        error instanceof Error && /^(Native video|Native H\.264|Invalid native|Continuous native)/.test(error.message)
          ? error.message : 'unavailable';
      console.warn('[RegisteredDeviceCapture] Native source unavailable', { reason });
      capture = await createRegisteredFrameVideo(target, frameController);
      console.info('[RegisteredDeviceCapture] Selected frame fallback');
    }
    return {
      mediaStream: capture.mediaStream,
      cleanup: () => {
        nativeController.abort();
        frameController.abort();
        capture.cleanup();
      },
    };
  } catch (error) {
    nativeController.abort();
    frameController.abort();
    throw error;
  }
}
