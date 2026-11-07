import { isCustomerHostGuestView } from '../../api/customer-host-transport';
import { isMobileNativeRuntimeView } from '../../api/private-native-runtime';
import {
  getNativeRemoteDeviceId,
  isNativeRemoteSessionContext,
  requestNativeDeviceAssetRead,
} from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { isDeviceLatestFrameRequest } from './deviceLatestFrame';

/** Durable proof reads must not inherit the selected chat's retained runtime generation. */
export const fetchDeviceScopedMedia = async (
  path: string,
  selectedDeviceId: string | null | undefined,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<Response | null> => {
  // The original native lease validates asset scope; no cloud-device handshake is needed.
  if (isMobileNativeRuntimeView() || isCustomerHostGuestView()) return null;
  const target = new URL(path, window.location.origin);
  const deviceId = target.searchParams.get('deviceId');
  if (deviceId && isNativeRemoteSessionContext() && target.pathname.includes('/session-assets/')) {
    const nativeDeviceId = getNativeRemoteDeviceId();
    if (!nativeDeviceId || selectedDeviceId !== nativeDeviceId) {
      throw new Error('Native media device scope is unavailable.');
    }
    if (deviceId !== nativeDeviceId) {
      if (!isDeviceLatestFrameRequest(path)) {
        throw new Error('Switch to this verified device in the native app before loading its media.');
      }
      const assetPath = target.pathname.startsWith('/session-assets/')
        ? `/remote-access/api${target.pathname}`
        : target.pathname;
      // Renderer cache keys are not part of the closed native asset capability.
      target.searchParams.delete('employeePreviewRefresh');
      const image = await requestNativeDeviceAssetRead({
        deviceId,
        path: `${assetPath}${target.search}`,
        signal,
      });
      const bytes = Uint8Array.from(atob(image.dataBase64), character => character.charCodeAt(0));
      return new Response(bytes, { headers: { 'Content-Type': image.contentType } });
    }
    // Use the already selected native channel; scoped browser connections cannot access its vault.
    // The caller's runtime request still verifies the account, channel scope and asset authorization.
    return null;
  }
  if (!deviceId || (!target.pathname.includes('/session-assets/') && deviceId === selectedDeviceId)) {
    return null;
  }
  const { requestScopedRemoteRaw } = await import('../../api/scoped-remote-request');
  // Passive thumbnails must not create device approval challenges. Explicit
  // navigation owns authentication; existing verified connections may serve media.
  return requestScopedRemoteRaw({ deviceId }, path, {
    headers, signal, verifiedConnectionOnly: deviceId !== selectedDeviceId,
  });
};
