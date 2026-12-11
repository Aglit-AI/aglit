import { nativeBrowserUi as p1_browserTools } from '../../../utils/native-control-ui';

import { parseNativeWindowReference, type LiveStream, type NativeWindowId } from '@aglit-ai/types';

import { p1_browser_useTools, p1_computer_useTools, p1_livestreamTools } from '../../../generated/tool-client';
import { getVisualStreamType } from '../live-stream/useVisualStreamInteraction';
import { extractNumericId, resolveBrowserStreamTarget } from '../live-stream/visualStreamIdentity';
import { openRegisteredDeviceStream } from '../live-stream/registeredDeviceStreamNavigation';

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
  // executeTool defaults UI actions to hidden; explicit focus belongs in the user card.
  userHidden: false,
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

const assertNativeFocusSucceeded = (result: unknown, target: {
  streamId?: string;
  windowId?: NativeWindowId;
}): void => {
  const record = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
  const outer = record(result);
  // A proxied device (mobile) can return the receipt only as JSON text content.
  const textReceipt = (value: Record<string, unknown> | undefined) => {
    const content = Array.isArray(value?.content) ? value.content : [];
    return content.flatMap(item => {
      const text = record(item)?.type === 'text' ? record(item)?.text : undefined;
      if (typeof text !== 'string') return [];
      try { return [record(JSON.parse(text))]; } catch { return []; }
    });
  };
  const base = [outer, record(outer?.data), record(outer?.raw)];
  const envelopes = [...base, ...base.flatMap(textReceipt)];
  const receipts = envelopes.flatMap(value => [value, record(value?.structuredContent)]).filter(Boolean);
  if (receipts.some(value => value?.isError === true || value?.success === false) ||
      !receipts.some(value => value?.success === true &&
        (target.streamId === undefined || value.streamId === target.streamId) &&
        (target.windowId === undefined || value.windowId === target.windowId))) {
    throw new Error('Exact native target activation was not confirmed.');
  }
};

export const focusLiveStreamPreviewTarget = async ({
  stream,
  employeeId,
  sessionId,
  deviceId,
  reveal = true,
}: {
  stream: LiveStream;
  employeeId?: string | null;
  sessionId?: string | null;
  deviceId?: string | null;
  reveal?: boolean;
}): Promise<boolean> => {
  if (openRegisteredDeviceStream(stream, employeeId)) return true;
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
    if (reveal && targetSessionId && typeof window !== 'undefined') {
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
  const windowId = parseNativeWindowReference(stream.windowId);
  // An archived screenshot without an exact window ID can still open its audit.
  // Opening the app again cannot establish the identity of the original window.
  if (streamType === 'app' && !windowId) return false;
  if (stream.captureTransport === 'native-screenshot-frames' && stream.streamId &&
      !hasLegacyNativeTabAlias) {
    const reason = 'Focus saved native stream from thumbnail from Console';
    const result = streamType === 'browser'
      ? await p1_browser_useTools.browser({ action: 'focus', stream_id: stream.streamId }, reason, context)
      : windowId && await p1_computer_useTools.computer(
          { action: 'focus', stream_id: stream.streamId, window_id: windowId }, reason, context
        );
    if (!result) return false;
    assertNativeFocusSucceeded(result, { streamId: stream.streamId,
      ...(streamType === 'app' && { windowId }) });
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

    const nativeWindowId = /^window[:_]/.test(stream.windowId ?? '')
      ? parseNativeWindowReference(stream.windowId)
      : undefined;
    if (nativeWindowId && stream.appId) {
      try {
        await p1_computer_useTools.computer(
          { action: 'focus_window', app_id: stream.appId, window_id: nativeWindowId },
          'Bring browser window to the front from live stream thumbnail from Console',
          context
        );
      } catch {
        // switch_tab already activated the tab; OS raise is best-effort.
      }
    }
    return revealFocusedDevice();
  }

  if (!windowId || !stream.appId || streamType !== 'app') return false;
  const result = await p1_computer_useTools.computer(
    { action: 'focus_window', app_id: stream.appId, window_id: windowId },
    'Focus exact app window from live stream thumbnail from Console',
    context
  );
  assertNativeFocusSucceeded(result, { windowId });
  return revealFocusedDevice();
};
