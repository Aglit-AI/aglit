import { buildEmployeeChatPath, type LiveStream } from '@aglit-ai/types';

import { matchRemoteRoute } from '../../../config/remote-route-paths';
import { getPublicAppOrigin } from '../../../config/service-endpoints';
import { openExternalUrl } from '../../../utils/externalLinks';
import { navigateWithinApp } from '../../../utils/appNavigation';
import { getAppHistoryDepth } from '../../../utils/appHistoryDepth';
import { isFloatingChatViewport } from '../../../constants/responsiveLayout';
import { minimizeExpandedChatForStream, selectMiniChatDesktop } from '../multi-chat/miniChatNavigation';

const DEVICE_VIEW_RETURN_KEY = 'aglitDeviceViewReturn';

type DeviceViewReturn = { href: string; depth: number };

/** The open chat, when the device view is opened from one. */
function currentChatHref(): string | null {
  const route = matchRemoteRoute(window.location.pathname, window.location.search);
  return route.page === 'chat' && route.sessionId
    ? window.location.pathname + window.location.search + window.location.hash
    : null;
}

function readDeviceViewReturn(): DeviceViewReturn | null {
  const value = (window.history.state as Record<string, unknown> | null)?.[DEVICE_VIEW_RETURN_KEY] as
    Partial<DeviceViewReturn> | undefined;
  if (typeof value?.href !== 'string' || typeof value.depth !== 'number') return null;
  // Pushed entries copy the previous history state. Only the device view entry
  // itself (same depth) still has the opening chat directly behind it.
  return value.depth === getAppHistoryDepth() ? { href: value.href, depth: value.depth } : null;
}

/**
 * Leaving a device view that a chat's stream thumbnail opened goes back to that
 * chat instead of staying on the device's new-chat page.
 */
export function returnFromRegisteredDeviceStream(): boolean {
  if (typeof window === 'undefined') return false;
  const target = readDeviceViewReturn();
  if (!target) return false;
  if (target.depth > 0) {
    window.history.back();
    return true;
  }
  return navigateWithinApp(target.href);
}

/** Reveal the chat's existing device stage, or reuse the owning device's viewer. */
export function openLiveStreamDesktop(
  stream: LiveStream,
  scope: { employeeId?: string | null; sessionId?: string | null; deviceId?: string | null }
): boolean {
  if (typeof window === 'undefined') return false;
  if (isFloatingChatViewport(window)) {
    if (openRegisteredDeviceStream(stream, scope.employeeId)) return true;
    const employeeId = stream.employeeId || scope.employeeId;
    if (employeeId && scope.deviceId) {
      selectMiniChatDesktop({ employeeId, deviceId: scope.deviceId });
      return true;
    }
  }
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
  const inline = isFloatingChatViewport(window);
  if (inline) minimizeExpandedChatForStream();
  else url.searchParams.set('desktopFullscreen', '1');
  const path = `${url.pathname}${url.search}`;
  const openingChat = currentChatHref();
  // Open the device's stream on the new-chat page in place; a full reload drops every
  // open chat, stream and the device channel. The public app origin often differs from
  // the page's (Console subdomain, phone WebView), so route by path, not by origin.
  if (navigateWithinApp(path)) {
    if (openingChat && !inline) {
      const ret: DeviceViewReturn = { href: openingChat, depth: getAppHistoryDepth() };
      window.history.replaceState({ ...window.history.state, [DEVICE_VIEW_RETURN_KEY]: ret }, '');
    }
    return true;
  }
  if (!openExternalUrl(url.href)) {
    window.location.assign(path);
  }
  return true;
}
