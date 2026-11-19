import { buildEmployeeChatPath, type LiveStream } from '@aglit-ai/types';

import { getPublicAppOrigin } from '../../../config/service-endpoints';
import { openExternalUrl } from '../../../utils/externalLinks';

export function getRegisteredDeviceStreamId(stream: Pick<LiveStream, 'streamId' | 'registeredDeviceId'> | null | undefined): string | undefined {
  return stream?.registeredDeviceId?.trim() ||
    (stream?.streamId?.startsWith('device:') ? stream.streamId.slice('device:'.length).trim() || undefined : undefined);
}

/** A peripheral's stream belongs to its registered device, not its capture host's desktop. */
export function openRegisteredDeviceStream(
  stream: LiveStream | null | undefined,
  fallbackEmployeeId?: string | null
): boolean {
  const deviceId = getRegisteredDeviceStreamId(stream);
  const employeeId = stream?.employeeId?.trim() || fallbackEmployeeId?.trim();
  if (!deviceId || !employeeId || typeof window === 'undefined') return false;
  const url = new URL(buildEmployeeChatPath(employeeId), getPublicAppOrigin());
  url.searchParams.set('deviceId', deviceId);
  url.searchParams.set('desktopFullscreen', '1');
  if (!openExternalUrl(url.href)) {
    // A stable name reuses this device's viewer without navigating the source chat.
    const viewer = window.open(url.href, `aglit-device-${encodeURIComponent(employeeId)}-${encodeURIComponent(deviceId)}`);
    if (viewer) viewer.opener = null;
  }
  return true;
}
