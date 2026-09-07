import { RuntimeApiEndpoint } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';

export interface RegisteredDeviceCaptureTarget {
  registeredDeviceId: string;
  workspaceId: string;
  primaryLaptopDeviceId: string;
  agentId: string;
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
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { alpha: false });
  if (!context || typeof canvas.captureStream !== 'function') {
    throw new Error('Registered screen video capture is unavailable');
  }
  const controller = new AbortController();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let mediaStream: MediaStream | undefined;
  const cleanup = () => {
    stopped = true;
    controller.abort();
    if (timer !== undefined) clearTimeout(timer);
    mediaStream?.getTracks().forEach(track => track.stop());
  };
  const readFrame = async () => {
    const result = await getRuntimeAPI().requestEndpoint(RuntimeApiEndpoint.GET_REGISTERED_DEVICE_WEB_RTC_FRAME, {
      input: {
        sessionId: target.chatSessionId,
        webrtcSessionId: target.webrtcSessionId,
        agentId: target.agentId,
        workspaceId: target.workspaceId,
        deviceId: target.primaryLaptopDeviceId,
        registeredDeviceId: target.registeredDeviceId,
      },
      transport: 'http',
      signal: controller.signal,
      cache: 'no-store',
    });
    if (result.registeredDeviceId !== target.registeredDeviceId || !result.pngBase64) {
      throw new Error('Captured frame does not match the registered target');
    }
    const image = new Image();
    image.src = 'data:image/png;base64,' + result.pngBase64;
    await image.decode();
    if (stopped) return;
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Registered screen frame is empty');
    if (canvas.width !== image.naturalWidth || canvas.height !== image.naturalHeight) {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
    }
    context.drawImage(image, 0, 0);
  };
  try {
    await readFrame();
    mediaStream = canvas.captureStream(3);
    mediaStream.getVideoTracks().forEach(track => { track.contentHint = 'detail'; });
  } catch (error) {
    cleanup();
    throw error;
  }
  let failures = 0;
  const pump = async () => {
    if (stopped) return;
    try {
      await readFrame();
      failures = 0;
    } catch {
      if (stopped) return;
      failures += 1;
      if (failures >= 3) {
        cleanup();
        return;
      }
    }
    if (!stopped) timer = setTimeout(pump, 350);
  };
  timer = setTimeout(pump, 350);
  return { mediaStream, cleanup };
}
