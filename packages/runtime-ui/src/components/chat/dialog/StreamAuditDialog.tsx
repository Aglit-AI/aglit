import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { memo, useCallback, useMemo, useState } from 'react';

import { type LiveStream, type ToolExecutionRecord, WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { Focus, Loader2 } from 'lucide-react';

import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';
import { ToolExecutionPill } from '../shared/ToolExecutionPill';
import { resolveToolTimelineTimestamp } from '../timelineModel';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { ChatSurfaceDialog } from './ChatSurfaceDialog';

type StreamAuditDialogProps = {
  isOpen: boolean;
  stream: LiveStream | null;
  sessionId?: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
  interactionBlocked?: boolean;
  /** Saved tool evidence to select instead of the latest frame. */
  startFrame?: number;
  auditCaption?: string;
  auditExecution?: ToolExecutionRecord | null;
  onClose: () => void;
  onLiveOpened?: () => void;
};

const getLatestVisualFrameTimestamp = (stream: LiveStream): number | undefined => {
  for (let index = (stream.frames?.length ?? 0) - 1; index >= 0; index -= 1) {
    const frame = stream.frames?.[index];
    if (frame?.type === 'visual' && Number.isFinite(frame.timestamp)) {
      return frame.timestamp;
    }
  }
  return undefined;
};

/** Saved evidence only; live desktop selection belongs to the mounted chat stage. */
export const StreamAuditDialog = memo(function StreamAuditDialog({
  isOpen,
  stream,
  sessionId,
  employeeId,
  deviceId,
  interactionBlocked = false,
  startFrame,
  auditCaption,
  auditExecution,
  onClose,
  onLiveOpened,
}: StreamAuditDialogProps) {
  const [focusing, setFocusing] = useState(false);
  const [focusError, setFocusError] = useState<string | null>(null);
  const [auditSeekKey, setAuditSeekKey] = useState(0);
  const isFileActivity = stream?.appId === WELL_KNOWN_APP_IDS.FILE;
  const scopedStream = useMemo(() => stream ? {
    ...stream,
    employeeId: stream.employeeId ?? employeeId ?? undefined,
    sessionId: stream.sessionId ?? sessionId ?? undefined,
  } : null, [employeeId, sessionId, stream]);
  const isEndedNativeStream = stream?.captureTransport === 'native-screenshot-frames' &&
    (stream.status === 'ended' || stream.status === 'error');
  const title = isFileActivity ? 'Files' :
    stream?.displayName?.trim() ||
    stream?.windowName?.trim() ||
    stream?.tabName?.trim() ||
    stream?.appName?.trim() ||
    'Activity';
  const latestFrameTimestamp = useMemo(
    () => (stream ? getLatestVisualFrameTimestamp(stream) : undefined),
    [stream]
  );
  const auditAnnotation = useMemo(() => {
    if (!auditExecution || isFileActivity) return undefined;
    const reason = auditExecution.metadata?.toolReason ??
      auditExecution.arguments?.x_aglit_ai_tool_reason;
    return {
      timestamp: startFrame ?? latestFrameTimestamp ?? resolveToolTimelineTimestamp(auditExecution),
      reason: typeof reason === 'string' ? reason.trim() : undefined,
      marker: <ToolExecutionPill tool={auditExecution} toolIndex={0}
        onToolClick={() => setAuditSeekKey(key => key + 1)} />,
    };
  }, [auditExecution, isFileActivity, latestFrameTimestamp, startFrame]);

  const handleFocus = useCallback(async () => {
    if (!stream || focusing) {
      return;
    }
    setFocusing(true);
    setFocusError(null);
    try {
      const focused = await focusLiveStreamPreviewTarget({
        stream,
        employeeId: stream.employeeId ?? employeeId,
        sessionId: stream.sessionId ?? sessionId,
        deviceId,
        reveal: true,
      });
      if (!focused) throw new Error('Saved target is unavailable.');
      onClose();
    } catch (error) {
      setFocusError('Unable to focus this target. It may have closed.');
      console.warn('[StreamAuditDialog] Failed to focus stream target:',
        error instanceof Error ? error.message : String(error));
    } finally {
      setFocusing(false);
    }
  }, [employeeId, deviceId, focusing, onClose, sessionId, stream]);

  if (!stream || !scopedStream) {
    return null;
  }

  return (
    <ChatSurfaceDialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      headerExtra={!isFileActivity && !isEndedNativeStream && stream.windowId ? (
        <button
          type="button"
          onClick={() => void handleFocus()}
          disabled={focusing}
          className="inline-flex h-9 items-center gap-2 rounded-full border border-neutral-200 bg-white px-3.5 text-sm font-medium text-neutral-700 shadow-sm transition hover:bg-neutral-50 hover:text-neutral-950 disabled:cursor-wait disabled:opacity-60"
          aria-label={`Bring ${title} to front`}
        >
          {focusing ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Focus className="h-4 w-4" aria-hidden="true" />
          )}
          <span className="hidden sm:inline">Bring to front</span>
        </button>
      ) : undefined}
    >
      {focusError ? <p role="alert" className="bg-white px-4 py-2 text-sm text-red-700">{focusError}</p> : null}
      {auditCaption ? <p className="shrink-0 border-b border-neutral-200 bg-neutral-50 px-4 py-2 text-xs text-neutral-600">{isFileActivity ? `${auditCaption} · Latest session files` : auditCaption}</p> : null}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <LiveStreamWindow
        key={`${stream.streamId}-${auditSeekKey}`}
        event={scopedStream}
        interactionBlocked={interactionBlocked}
        suppressInteractionBlockedNotice
        attachmentSessionId={sessionId ?? stream.sessionId}
        signalingSessionId={sessionId ?? stream.sessionId}
        variant="full"
        isFullscreenOverride={isMobileNativeRuntimeView()}
        onToggleFullscreen={isMobileNativeRuntimeView() ? onClose : undefined}
        startFrame={startFrame ?? latestFrameTimestamp}
        onClose={onClose}
        onLiveOpened={onLiveOpened ?? onClose}
        showControls={false}
        showAuditFramesByDefault
        auditAnnotation={auditAnnotation}
        hideWindowHeader
        borderless
        deviceId={deviceId}
        className="h-full min-h-0 w-full overflow-hidden rounded-none border-0 bg-black shadow-none"
      />
      </div>
    </ChatSurfaceDialog>
  );
});
