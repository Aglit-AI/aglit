import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';
import { getRuntimeAPI } from '../../api/runtime-api';
import { createRegisteredNativeVideo } from './registeredDeviceNativeVideo';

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
  const controller = new AbortController();
  const prepared = createRuntimeApiClient().prepare(RuntimeApiEndpoint.GET_REGISTERED_DEVICE_WEB_RTC_VIDEO, {
    sessionId: target.chatSessionId, webrtcSessionId: target.webrtcSessionId,
    agentId: target.agentId, workspaceId: target.workspaceId,
    deviceId: target.primaryLaptopDeviceId, registeredDeviceId: target.registeredDeviceId,
  });
  // Bound connection and first-frame startup together. A stalled bridge must
  // not retain a pending publisher indefinitely during device switching.
  const startupTimer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await getRuntimeAPI().fetchRaw(prepared.method, prepared.path, prepared.body, {
      sessionId: target.chatSessionId, signal: controller.signal, cache: 'no-store',
    });
    if (!response.ok || !response.body ||
        !response.headers.get('content-type')?.startsWith('application/octet-stream')) {
      throw new Error('Continuous registered device video is unavailable');
    }
    return await createRegisteredNativeVideo(response.body, () => controller.abort());
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    clearTimeout(startupTimer);
  }
}
