import { isCustomerHostGuestView } from '../../api/customer-host-transport';
import { nativeWorkspaceResponse } from '../../api/native-workspace-transport';
import { isMobileNativeRuntimeView, mobileNativeRuntimeDeviceId, privateNativeRuntimeResponse } from '../../api/private-native-runtime';
import { isElectronDesktopContext } from '../../config/app-execution-context';
import {
  getNativeRemoteDeviceId,
  hasNativeNotificationAttention,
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
  if (deviceId && isNativeRemoteSessionContext() && target.origin === window.location.origin &&
      target.pathname.includes('/session-assets/')) {
    const nativeDeviceId = getNativeRemoteDeviceId();
    const localDeviceId = mobileNativeRuntimeDeviceId();
    if (deviceId === nativeDeviceId || deviceId === localDeviceId) return null;
    // With a phone employee selected, the phone's own runtime reads other computers' desktop
    // previews over their verified sessions. The notification read channel is not installed in
    // that view, so trying it first refused every remote thumbnail in the employee list.
    if (isMobileNativeRuntimeView() && isDeviceLatestFrameRequest(path)) {
      return privateNativeRuntimeResponse('GET', desktopPreviewPath(target), undefined, { signal });
    }
    if (hasNativeNotificationAttention()) {
      return imageResponse(await requestNativeDeviceAssetRead({ deviceId, path: desktopPreviewPath(target), signal }));
    }
    if (!isDeviceLatestFrameRequest(path)) {
      throw Object.assign(new Error('Update Aglit to load proof from other verified computers.'), { status: 426 });
    }
    if (isMobileNativeRuntimeView()) {
      return privateNativeRuntimeResponse('GET', desktopPreviewPath(target), undefined, { signal });
    }
    if (!nativeDeviceId || selectedDeviceId !== nativeDeviceId) {
      throw new Error('Native media device scope is unavailable.');
    }
    return imageResponse(await requestNativeDeviceAssetRead({ deviceId, path: desktopPreviewPath(target), signal }));
  }
  if (isMobileNativeRuntimeView()) return null;
  if (deviceId && isElectronDesktopContext() && target.origin === window.location.origin &&
      target.searchParams.getAll('deviceId').length === 1 &&
      isDeviceLatestFrameRequest(target.pathname)) {
    return nativeWorkspaceResponse(deviceId, 'GET', desktopPreviewPath(target), undefined, { signal });
  }
  if (!deviceId || (!target.pathname.includes('/session-assets/') && deviceId === selectedDeviceId)) {
    return null;
  }
  const { requestScopedRemoteRaw } = await import('../../api/scoped-remote-request');
  // Passive thumbnails may reconnect with existing enrollment. Explicit
  // navigation owns any new device pairing.
  return requestScopedRemoteRaw({ deviceId }, path, {
    headers, signal, enrollmentOnly: deviceId !== selectedDeviceId,
    cachedDevicePreview: isDeviceLatestFrameRequest(path) && target.searchParams.get('captureMode') === 'cached',
  });
};
