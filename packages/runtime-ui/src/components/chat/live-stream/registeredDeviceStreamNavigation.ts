import { buildEmployeeChatPath, type LiveStream } from '@aglit-ai/types';

import { getPublicAppOrigin } from '../../../config/service-endpoints';
import { openExternalUrl } from '../../../utils/externalLinks';
import { navigateWithinApp } from '../../../utils/appNavigation';

/** Reveal the chat's existing device stage, or reuse the owning device's viewer. */
export function openLiveStreamDesktop(
  stream: LiveStream,
  scope: { employeeId?: string | null; sessionId?: string | null; deviceId?: string | null }
): boolean {
  if (typeof window === 'undefined') return false;
  const sessionId = stream.sessionId || scope.sessionId;
  if (sessionId) {
    const selection = new CustomEvent(`aglit-session-event-${sessionId}`, {
      cancelable: true,
      detail: { type: 'live_stream_expand', streamId: stream.streamId, targetSessionId: sessionId,
        targetDeviceId: getRegisteredDeviceStreamId(stream) || scope.deviceId },
    });
    window.dispatchEvent(selection);
    if (selection.defaultPrevented) return true;
  }
  return openRegisteredDeviceStream({
    ...stream,
    registeredDeviceId: getRegisteredDeviceStreamId(stream) || scope.deviceId || undefined,
  }, scope.employeeId);
}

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
  const path = `${url.pathname}${url.search}`;
  // Open the device's stream on the new-chat page in place; a full reload drops every
  // open chat, stream and the device channel. The public app origin often differs from
  // the page's (Console subdomain, phone WebView), so route by path, not by origin.
  if (navigateWithinApp(path)) return true;
  if (!openExternalUrl(url.href)) {
    window.location.assign(path);
  }
  return true;
}
