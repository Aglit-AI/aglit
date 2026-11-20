import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';
import { memo, useCallback, useMemo, useState } from 'react';

import { type LiveStream, type ToolExecutionRecord, WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { Focus, Loader2 } from 'lucide-react';

import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';
import { ToolExecutionPill } from '../shared/ToolExecutionPill';
import { resolveToolTimelineTimestamp } from '../timelineModel';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { ChatSurfaceDialog } from './ChatSurfaceDialog';

type ActivityStreamDialogProps = {
  isOpen: boolean;
  stream: LiveStream | null;
  sessionId?: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
  interactionBlocked?: boolean;
  audit?: boolean;
  /** Saved tool evidence to select instead of the latest frame. */
  startFrame?: number;
  auditCaption?: string;
  auditExecution?: ToolExecutionRecord | null;
  onClose: () => void;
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

export const ActivityStreamDialog = memo(function ActivityStreamDialog({
  isOpen,
  stream,
  sessionId,
  employeeId,
  deviceId,
  interactionBlocked = false,
  audit = true,
  startFrame,
  auditCaption,
  auditExecution,
  onClose,
}: ActivityStreamDialogProps) {
  const [focusing, setFocusing] = useState(false);
  const [focusError, setFocusError] = useState<string | null>(null);
  const [auditSeekKey, setAuditSeekKey] = useState(0);
  const isFileActivity = stream?.appId === WELL_KNOWN_APP_IDS.FILE;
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
    if (!audit || !auditExecution || isFileActivity) return undefined;
    const reason = auditExecution.metadata?.toolReason ??
      auditExecution.arguments?.x_aglit_ai_tool_reason;
    return {
      timestamp: startFrame ?? latestFrameTimestamp ?? resolveToolTimelineTimestamp(auditExecution),
      reason: typeof reason === 'string' ? reason.trim() : undefined,
      marker: <ToolExecutionPill tool={auditExecution} toolIndex={0}
        onToolClick={() => setAuditSeekKey(key => key + 1)} />,
    };
  }, [audit, auditExecution, isFileActivity, latestFrameTimestamp, startFrame]);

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
        reveal: audit,
      });
      if (!focused) throw new Error('Saved target is unavailable.');
      if (audit) onClose();
    } catch (error) {
      setFocusError('Unable to focus this target. It may have closed.');
      console.warn('[ActivityStreamDialog] Failed to focus stream target:', error);
    } finally {
      setFocusing(false);
    }
  }, [audit, employeeId, deviceId, focusing, onClose, sessionId, stream]);

  if (!stream) {
    return null;
  }

  return (
    <ChatSurfaceDialog
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      fullScreen={!audit}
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
        event={stream}
        interactionBlocked={interactionBlocked}
        suppressInteractionBlockedNotice={audit}
        attachmentSessionId={sessionId ?? stream.sessionId}
        signalingSessionId={sessionId ?? stream.sessionId}
        variant="full"
        isFullscreenOverride={isMobileNativeRuntimeView()}
        onToggleFullscreen={isMobileNativeRuntimeView() ? onClose : undefined}
        startFrame={audit ? startFrame ?? latestFrameTimestamp : undefined}
        onClose={onClose}
        showControls={false}
        showAuditFramesByDefault={audit}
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
