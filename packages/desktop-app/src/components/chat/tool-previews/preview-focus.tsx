import { nativeBrowserUi as p1_browserTools, nativeComputerUi as p1_desktopTools } from '../../../utils/native-control-ui';
import { memo } from 'react';

import type { LiveStream } from '@aglit-ai/types';

import { p1_codex_browserTools, p1_codex_computerTools } from '../../../generated/tool-client';
import { getVisualStreamType } from '../live-stream/useVisualStreamInteraction';
import { extractNumericId, resolveBrowserStreamTarget } from '../live-stream/visualStreamIdentity';
import type { ToolPreviewFocusTarget } from './preview-focus-target';

export { type ToolPreviewFocusTarget, resolveToolPreviewFocusTarget } from './preview-focus-target';

type LiveStreamFocusContext = {
  agentId?: string | null;
  sessionId?: string | null;
  deviceId?: string | null;
};

const buildFocusContext = ({
  agentId,
  sessionId,
  deviceId,
}: LiveStreamFocusContext): Record<string, unknown> => ({
  agentId: agentId ?? undefined,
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
  if (result?.success === false || data?.success === false) {
    throw new Error(
      result?.error || data?.error || 'The requested tab or window could not be focused.'
    );
  }
};

export const focusToolPreviewTarget = async ({
  target,
  agentId,
  sessionId,
  deviceId,
}: {
  target: ToolPreviewFocusTarget;
  agentId?: string;
  sessionId?: string;
  deviceId?: string | null;
}): Promise<void> => {
  const context = buildFocusContext({ agentId, sessionId, deviceId });

  if (target.kind === 'browser-tab') {
    const result = await p1_browserTools.browser(
      {
        action: 'switch_tab',
        tabId: target.tabId,
        focus_window: true,
      },
      'UI: Focus exact browser tab from tool preview',
      context
    );
    assertToolSucceeded(result);
    return;
  }

  if (target.display != null) {
    const result = await p1_desktopTools.desktop(
      {
        action: 'view',
        ...(target.appId ? { appId: target.appId } : {}),
        display: target.display,
        fast: true,
        visionMode: 'skip',
      },
      'UI: Focus exact desktop display from tool preview',
      context
    );
    assertToolSucceeded(result);
    return;
  }

  if (target.windowId == null) {
    return;
  }

  const numericWindowId =
    typeof target.windowId === 'number'
      ? target.windowId
      : extractNumericId(String(target.windowId), { prefix: 'window' });
  if (numericWindowId == null) {
    return;
  }

  const result = await p1_desktopTools.desktop(
    {
      action: 'focus',
      ...(target.appId ? { appId: target.appId } : {}),
      windowId: numericWindowId,
    },
    'UI: Focus exact app or window from tool preview',
    context
  );
  assertToolSucceeded(result);
};

export const focusLiveStreamPreviewTarget = async ({
  stream,
  agentId,
  sessionId,
  deviceId,
}: {
  stream: LiveStream;
  agentId?: string | null;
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
    agentId: stream.agentId ?? agentId,
    sessionId: stream.sessionId ?? sessionId,
    deviceId,
  });

  if (stream.captureTransport === 'native-screenshot-frames' && stream.streamId) {
    const focus = streamType === 'browser'
      ? p1_codex_browserTools.browser
      : p1_codex_computerTools.computer;
    const result = await focus(
      { action: 'focus', stream_id: stream.streamId },
      'UI: Focus saved native stream from thumbnail',
      context
    );
    assertToolSucceeded(result);
    return true;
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
      'UI: Focus exact browser tab from live stream thumbnail',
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
          'UI: Bring browser window to the front from live stream thumbnail',
          context
        );
      } catch {
        // switch_tab already activated the tab; OS raise is best-effort.
      }
    }
    return true;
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
    'UI: Focus exact app or window from live stream thumbnail',
    context
  );
  assertToolSucceeded(result);
  return true;
};

export const ToolPreviewFocusProvider = memo(
  ({
    children,
  }: {
    target: ToolPreviewFocusTarget | null;
    agentId?: string;
    sessionId?: string;
    children?: React.ReactNode;
  }) => children
);
ToolPreviewFocusProvider.displayName = 'ToolPreviewFocusProvider';
