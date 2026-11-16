import { nativeBrowserUi as p1_browserTools, nativeComputerUi as p1_desktopTools } from '../../../utils/native-control-ui';

import type { LiveStream } from '@aglit-ai/types';

import { p1_browser_useTools, p1_computer_useTools, p1_livestreamTools } from '../../../generated/tool-client';
import { getVisualStreamType } from '../live-stream/useVisualStreamInteraction';
import { extractNumericId, resolveBrowserStreamTarget } from '../live-stream/visualStreamIdentity';

type LiveStreamFocusContext = {
  employeeId?: string | null;
  sessionId?: string | null;
  deviceId?: string | null;
};

const buildFocusContext = ({
  employeeId,
  sessionId,
  deviceId,
}: LiveStreamFocusContext): Record<string, unknown> => ({
  employeeId: employeeId ?? undefined,
  sessionId: sessionId ?? undefined,
  ...(deviceId ? { deviceId } : {}),
  source: 'user' as const,
  userInitiated: true,
  userHidden: true,
});

const assertToolSucceeded = (
  result: { success?: boolean; error?: string; data?: unknown } | void
): void => {
  const data =
    result?.data && typeof result.data === 'object'
      ? (result.data as { success?: boolean; error?: string })
      : undefined;
  // Older runtimes can wrap a rejected browser activation in a successful tool envelope.
  if (result?.success === false || data?.success === false ||
      (result?.success !== true && data?.success !== true)) {
    throw new Error(
      result?.error || data?.error || 'The requested tab or window could not be focused.'
    );
  }
};

const assertNativeFocusSucceeded = (result: unknown, streamId: string): void => {
  const record = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
  const outer = record(result);
  const envelopes = [outer, record(outer?.data), record(outer?.raw)];
  const receipts = envelopes.flatMap(value => [value, record(value?.structuredContent)]).filter(Boolean);
  if (receipts.some(value => value?.isError === true || value?.success === false) ||
      !receipts.some(value => value?.success === true && value?.streamId === streamId)) {
    throw new Error('Exact native target activation was not confirmed.');
  }
};

export const focusLiveStreamPreviewTarget = async ({
  stream,
  employeeId,
  sessionId,
  deviceId,
}: {
  stream: LiveStream;
  employeeId?: string | null;
  sessionId?: string | null;
  deviceId?: string | null;
}): Promise<boolean> => {
  // Legacy Chrome tab streams were labeled as apps. An explicit tab ID identifies
  // the extension target; its window ID belongs to Chrome, not the native desktop.
  const hasBrowserTab =
    extractNumericId(stream.tabId) != null && getVisualStreamType(stream.appId ?? '') === 'browser';
  const streamType = hasBrowserTab
    ? 'browser'
    : getVisualStreamType(stream.appId ?? '', stream.type);
  const { isExtensionBrowserStream, browserTabId } = resolveBrowserStreamTarget({
    appId: stream.appId,
    streamId: stream.streamId,
    windowId: stream.windowId,
    tabId: stream.tabId,
    streamType,
  });
  const context = buildFocusContext({
    employeeId: stream.employeeId ?? employeeId,
    sessionId: stream.sessionId ?? sessionId,
    deviceId,
  });
  const revealFocusedDevice = (): true => {
    const targetSessionId = stream.sessionId ?? sessionId;
    if (targetSessionId && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(`aglit-session-event-${targetSessionId}`, {
        detail: { type: 'live_stream_focus', streamId: stream.streamId },
      }));
    }
    return true;
  };

  if (stream.appId === 'terminal') {
    const result = await p1_livestreamTools.livestream(
      { action: 'focus', stream_id: stream.streamId },
      'Open the original terminal stream from its saved proof',
      context
    );
    assertToolSucceeded(result);
    return revealFocusedDevice();
  }

  // Older publications replaced native receipt IDs with their Chrome tab ID.
  // Re-observe that exact tab through the canonical adapter to recover its binding.
  const hasLegacyNativeTabAlias = streamType === 'browser' && browserTabId != null &&
    stream.streamId === String(browserTabId);
  if (stream.captureTransport === 'native-screenshot-frames' && streamType === 'app' &&
      stream.appId && extractNumericId(stream.windowId, { prefix: 'window' }) == null) {
    // An old app screenshot has no OS handle. Observe the app again through the
    // canonical capture path; only a new exact-window receipt may authorize focus.
    const observed = await p1_desktopTools.desktop(
      { action: 'capture', appId: stream.appId },
      'Refresh app thumbnail target before focus from Console',
      context
    );
    assertToolSucceeded(observed);
    const target = observed?.data;
    if (target?.appId !== stream.appId || target?.focusSupported !== true ||
        typeof target.streamId !== 'string' || !target.streamId || target.streamId === stream.streamId ||
        !/^[1-9]\d{0,15}$/.test(String(target.windowId)) ||
        !Number.isSafeInteger(Number(target.windowId))) return false;
    const focused = await p1_computer_useTools.computer(
      { action: 'focus', stream_id: target.streamId },
      'Focus freshly verified app thumbnail target from Console',
      context
    );
    assertNativeFocusSucceeded(focused, target.streamId);
    return revealFocusedDevice();
  }
  if (stream.captureTransport === 'native-screenshot-frames' && stream.streamId &&
      !hasLegacyNativeTabAlias) {
    const focus = streamType === 'browser'
      ? p1_browser_useTools.browser
      : p1_computer_useTools.computer;
    const result = await focus(
      { action: 'focus', stream_id: stream.streamId },
      'Focus saved native stream from thumbnail from Console',
      context
    );
    assertNativeFocusSucceeded(result, stream.streamId);
    return revealFocusedDevice();
  }

  if (isExtensionBrowserStream) {
    if (browserTabId == null) {
      return false;
    }
    const result = await p1_browserTools.browser(
      {
        action: 'switch_tab',
        tabId: browserTabId,
        focus_window: true,
      },
      'Focus exact browser tab from live stream thumbnail from Console',
      context
    );
    assertToolSucceeded(result);

    const nativeWindowId = /^window:\d+/i.test(String(stream.windowId ?? '').trim())
      ? extractNumericId(stream.windowId, { prefix: 'window' })
      : null;
    if (nativeWindowId != null) {
      try {
        await p1_desktopTools.desktop(
          {
            action: 'focus',
            windowId: nativeWindowId,
            ...(stream.appId ? { appId: stream.appId } : {}),
          },
          'Bring browser window to the front from live stream thumbnail from Console',
          context
        );
      } catch {
        // switch_tab already activated the tab; OS raise is best-effort.
      }
    }
    return revealFocusedDevice();
  }

  const numericWindowId = extractNumericId(stream.windowId, { prefix: 'window' });
  if (numericWindowId == null) {
    return false;
  }
  const result = await p1_desktopTools.desktop(
    {
      action: 'focus',
      windowId: numericWindowId,
      ...(stream.appId ? { appId: stream.appId } : {}),
    },
    'Focus exact app or window from live stream thumbnail from Console',
    context
  );
  assertToolSucceeded(result);
  return revealFocusedDevice();
};
