import { nativeBrowserUi as p1_browserTools, nativeComputerUi as p1_desktopTools } from '../../../utils/native-control-ui';
import { createContext, memo, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';

import type { LiveStream, ToolExecutionRecord } from '@aglit-ai/types';

import { p1_codex_browserTools, p1_codex_computerTools } from '../../../generated/tool-client';
import { useFocusedLiveStreamStore } from '../../../stores/focusedLiveStreamStore';
import { ExpandableSecureImage, type ExpandableSecureImageProps } from '../../shared/ExpandableSecureMedia';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';
import { useToolPreviewScope } from './ToolPreviewScopeContext';
import { getVisualStreamType } from '../live-stream/useVisualStreamInteraction';
import { extractNumericId, resolveBrowserStreamTarget } from '../live-stream/visualStreamIdentity';
import { resolveToolPreviewFocusTarget, type ToolPreviewFocusTarget } from './preview-focus-target';

export { type ToolPreviewFocusTarget, resolveToolPreviewFocusTarget } from './preview-focus-target';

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

export const focusToolPreviewTarget = async ({
  target,
  employeeId,
  sessionId,
  deviceId,
}: {
  target: ToolPreviewFocusTarget;
  employeeId?: string;
  sessionId?: string;
  deviceId?: string | null;
}): Promise<void> => {
  const context = buildFocusContext({ employeeId, sessionId, deviceId });

  if (target.kind === 'native-stream') {
    const focus = target.surface === 'browser'
      ? p1_codex_browserTools.browser
      : p1_codex_computerTools.computer;
    const result = await focus(
      { action: 'focus', stream_id: target.streamId },
      'UI: Focus exact saved native target from tool preview',
      context
    );
    assertNativeFocusSucceeded(result, target.streamId);
    return;
  }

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
    throw new Error('The saved target has no exact window.');
  }

  const numericWindowId =
    typeof target.windowId === 'number'
      ? target.windowId
      : extractNumericId(String(target.windowId), { prefix: 'window' });
  if (numericWindowId == null) {
    throw new Error('The saved target has no supported exact window.');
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

  if (stream.captureTransport === 'native-screenshot-frames' && stream.streamId) {
    const focus = streamType === 'browser'
      ? p1_codex_browserTools.browser
      : p1_codex_computerTools.computer;
    const result = await focus(
      { action: 'focus', stream_id: stream.streamId },
      'UI: Focus saved native stream from thumbnail',
      context
    );
    assertNativeFocusSucceeded(result, stream.streamId);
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

const ToolPreviewFocusContext = createContext<(() => void) | undefined>(undefined);
export const useToolPreviewFocus = () => useContext(ToolPreviewFocusContext);

export const ToolPreviewImage = (props: ExpandableSecureImageProps) => {
  const activate = useToolPreviewFocus();
  return <ExpandableSecureImage {...props} onActivate={activate} />;
};

/** The containing chat supplies routing scope; backend metadata supplies the saved target. */
export function ToolExecutionPreviewFocusProvider({ execution, sessionId, enabled = true, onFocused, children }: {
  execution: ToolExecutionRecord | null;
  sessionId?: string | null;
  enabled?: boolean;
  onFocused?: () => void;
  children?: React.ReactNode;
}) {
  const chatScope = useToolPreviewScope();
  const metadata = execution ? resolveToolPreviewMetadata(execution) : undefined;
  const agent = execution?.metadata?.employeeId;
  const recordedSession = execution?.metadata?.sessionId;
  const device = execution?.metadata?.deviceId;
  const topLevelSession = (execution as (ToolExecutionRecord & { sessionId?: unknown }) | null)?.sessionId;
  const scoped = chatScope && (sessionId ?? recordedSession ?? chatScope.sessionId) === chatScope.sessionId &&
    (agent == null || agent === chatScope.employeeId) &&
    (recordedSession == null || recordedSession === chatScope.sessionId) &&
    (topLevelSession == null || topLevelSession === chatScope.sessionId) &&
    (device == null || device === chatScope.deviceId) &&
    (metadata?.employeeId == null || metadata.employeeId === chatScope.employeeId) &&
    (metadata?.sessionId == null || metadata.sessionId === chatScope.sessionId) &&
    (metadata?.deviceId == null || metadata.deviceId === chatScope.deviceId) ? chatScope : null;
  const target = enabled && execution ? resolveToolPreviewFocusTarget({
    args: execution.arguments as Record<string, unknown> | undefined,
    metadata,
  }) : null;
  return (
    <ToolPreviewFocusProvider target={target} employeeId={scoped?.employeeId} sessionId={scoped?.sessionId}
      deviceId={scoped?.deviceId} streamId={typeof metadata?.streamId === 'string' ? metadata.streamId : undefined}
      onFocused={onFocused}>
      {children}
    </ToolPreviewFocusProvider>
  );
}

export const ToolPreviewFocusProvider = memo(
  ({
    children,
    target,
    employeeId,
    sessionId,
    deviceId,
    streamId,
    onFocused,
  }: {
    target: ToolPreviewFocusTarget | null;
    employeeId?: string;
    sessionId?: string;
    deviceId?: string | null;
    streamId?: string;
    onFocused?: () => void;
    children?: React.ReactNode;
  }) => {
    const busy = useRef(false);
    const generation = useRef(0);
    const [status, setStatus] = useState('');
    const targetKey = JSON.stringify(target);
    useLayoutEffect(() => {
      generation.current += 1;
      setStatus('');
      return () => { generation.current += 1; };
    }, [targetKey, employeeId, sessionId, deviceId, streamId]);
    const activate = useCallback(() => {
      if (busy.current || !target) return;
      if (!employeeId || !sessionId) {
        setStatus('The original conversation for this saved target is unavailable.');
        return;
      }
      busy.current = true;
      const started = generation.current;
      setStatus('Opening saved target…');
      void focusToolPreviewTarget({ target, employeeId, sessionId, deviceId }).then(() => {
        if (generation.current !== started) return;
        const savedStreamId = target.kind === 'native-stream' ? target.streamId : streamId;
        if (savedStreamId) {
          useFocusedLiveStreamStore.getState().focusStream({
            sessionId, streamId: savedStreamId, source: 'tool_preview_thumbnail',
          });
          window.dispatchEvent(new CustomEvent(`aglit-session-event-${sessionId}`, {
            detail: { type: 'live_stream_expand', streamId: savedStreamId },
          }));
        }
        setStatus('');
        onFocused?.();
      }).catch(() => {
        if (generation.current === started) {
          setStatus('The saved tab or window could not be focused. Restore this exact target in its original conversation.');
        }
      }).finally(() => { busy.current = false; });
    }, [target, employeeId, sessionId, deviceId, streamId, onFocused]);
    return (
      <ToolPreviewFocusContext.Provider value={target ? activate : undefined}>
        {children}
        {status ? <span role="status" className="fixed bottom-4 left-1/2 z-[100050] max-w-[90vw] -translate-x-1/2 rounded bg-neutral-950 px-3 py-2 text-xs text-white shadow-lg">{status}</span> : null}
      </ToolPreviewFocusContext.Provider>
    );
  }
);
ToolPreviewFocusProvider.displayName = 'ToolPreviewFocusProvider';
