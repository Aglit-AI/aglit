import { isCustomerHostGuestView } from '../../api/customer-host-transport';
import { isMobileNativeRuntimeView, mobileNativeRuntimeDeviceId, privateNativeRuntimeResponse } from '../../api/private-native-runtime';
import {
  getNativeRemoteDeviceId,
  isNativeRemoteSessionContext,
  requestNativeDeviceAssetRead,
} from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { isDeviceLatestFrameRequest } from './deviceLatestFrame';

const desktopPreviewPath = (target: URL): string => {
  const path = target.pathname.startsWith('/session-assets/') ? `/remote-access/api${target.pathname}` : target.pathname;
  target.searchParams.delete('employeePreviewRefresh');
  return `${path}${target.search}`;
};

const imageResponse = ({ dataBase64, contentType }: { dataBase64: string; contentType: string }): Response =>
  new Response(Uint8Array.from(atob(dataBase64), character => character.charCodeAt(0)), { headers: { 'Content-Type': contentType } });

/** Durable proof reads must not inherit the selected chat's retained runtime generation. */
export const fetchDeviceScopedMedia = async (
  path: string,
  selectedDeviceId: string | null | undefined,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<Response | null> => {
  // The original native lease validates asset scope; no cloud-device handshake is needed.
  const target = new URL(path, window.location.origin);
  const deviceId = target.searchParams.get('deviceId');
  if (isCustomerHostGuestView()) return null;
  if (isMobileNativeRuntimeView()) {
    if (deviceId && deviceId !== mobileNativeRuntimeDeviceId() && target.origin === window.location.origin && isDeviceLatestFrameRequest(path)) {
      return privateNativeRuntimeResponse('GET', desktopPreviewPath(target), undefined, { signal });
    }
    return null;
  }
  if (deviceId && isNativeRemoteSessionContext() && target.pathname.includes('/session-assets/')) {
    const nativeDeviceId = getNativeRemoteDeviceId();
    if (!nativeDeviceId || selectedDeviceId !== nativeDeviceId) {
      throw new Error('Native media device scope is unavailable.');
    }
    if (deviceId !== nativeDeviceId) {
      if (!isDeviceLatestFrameRequest(path)) {
        throw new Error('Switch to this verified device in the native app before loading its media.');
      }
      const image = await requestNativeDeviceAssetRead({
        deviceId,
        path: desktopPreviewPath(target),
        signal,
      });
      return imageResponse(image);
    }
    // Use the already selected native channel; scoped browser connections cannot access its vault.
    // The caller's runtime request still verifies the account, channel scope and asset authorization.
    return null;
  }
  if (!deviceId || (!target.pathname.includes('/session-assets/') && deviceId === selectedDeviceId)) {
    return null;
  }
  const { requestScopedRemoteRaw } = await import('../../api/scoped-remote-request');
  // Passive thumbnails may reconnect with existing enrollment. Explicit
  // navigation owns any new device pairing.
  return requestScopedRemoteRaw({ deviceId }, path, {
    headers, signal, enrollmentOnly: deviceId !== selectedDeviceId,
  });
};
