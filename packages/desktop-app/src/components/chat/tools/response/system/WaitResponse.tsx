import { memo, useEffect, useState } from 'react';

import { ToolLiveStreamPreview } from '../../../live-stream/ToolLiveStreamPreview';
import { useIsTimelineToolPreview } from '../../../tool-previews/TimelineToolPreviewContext';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Actual tool output format from wait-tool.ts */
interface WaitToolOutput {
  actualSeconds?: number;
  waitedSeconds?: number;
  requestedSeconds?: number;
  effectiveSeconds?: number;
  isExecuting?: boolean;
  timedOut?: boolean;
  statusLabel?: string;
  statusDetail?: string;
}

/** Response preview for p1_system_wait - shows how long the agent waited */
export const WaitResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
  const isTimelinePreview = useIsTimelineToolPreview();
  const streamId = typeof args.stream_id === 'string' ? args.stream_id.trim() : '';
  const typedResult = extractTypedOutput<WaitToolOutput>(result, _meta);
  const actualSeconds =
    typeof typedResult?.actualSeconds === 'number'
      ? typedResult.actualSeconds
      : typeof typedResult?.waitedSeconds === 'number'
        ? typedResult.waitedSeconds
        : null;
  const requestedSeconds =
    typeof typedResult?.effectiveSeconds === 'number'
      ? typedResult.effectiveSeconds
      : typeof typedResult?.requestedSeconds === 'number'
        ? typedResult.requestedSeconds
        : typeof args.seconds === 'number'
          ? args.seconds
          : null;
  const stillWaiting = !isError && typedResult?.isExecuting === true;
  // Compact history retains the backend's safe opening paragraph, not its metadata.
  // Never render the instruction/mailbox paragraphs that follow it.
  const responseText =
    result && typeof result === 'object' && 'content' in result && Array.isArray(result.content)
      ? result.content.find(item => item?.type === 'text')?.text
      : null;
  const safeEnvelopeSummary =
    typeof responseText === 'string' &&
    /^(Wait finished|Wait interrupted|New message received|No new messages|Task finished|Task wait timed out|Waiting for the current action)(\n|$)/.test(
      responseText
    )
      ? responseText.trim().split(/\n\s*\n/, 1)[0]
      : '';
  const summary =
    typeof result === 'string' && !/^[\[{]/.test(result.trimStart())
      ? result.trim().split(/\n\s*\n/, 1)[0]
      : safeEnvelopeSummary;
  const [summaryTitle, ...summaryLines] = summary.split('\n');
  const statusLabel =
    typedResult?.statusLabel ||
    summaryTitle ||
    _meta?.actionLabel ||
    (isError
      ? 'Wait did not complete'
      : stillWaiting
        ? 'Still waiting'
        : actualSeconds !== null
          ? `Waited ${actualSeconds.toFixed(1)}s`
          : `Waiting ${(requestedSeconds ?? 0).toFixed(1)}s`);
  const statusDetail = typedResult?.statusDetail || summaryLines.join('\n');

  const initialRemaining = Math.max(0, Math.ceil((requestedSeconds ?? 0) - (actualSeconds ?? 0)));
  const [remaining, setRemaining] = useState(initialRemaining);

  useEffect(() => {
    setRemaining(initialRemaining);
    if (!stillWaiting) return;
    const interval = window.setInterval(() => {
      setRemaining(current => Math.max(0, current - 1));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [initialRemaining, stillWaiting]);

  if (streamId) {
    const statusLabel = isError
      ? 'Wait did not complete'
      : stillWaiting
        ? remaining > 0
          ? `Waiting · ${remaining}s`
          : 'Continuing…'
        : actualSeconds !== null
          ? `Continued after ${actualSeconds.toFixed(1)}s`
          : 'Latest update';
    return (
      <div className="relative">
        <ToolLiveStreamPreview
          title="Wait updates"
          streamId={streamId}
          preferLiveStreamFrames
          hideHeader
          maxHeight="120px"
          emptyLabel="Waiting for the first live update…"
        />
        {!isTimelinePreview && (
          <div
            className={`pointer-events-none absolute top-2 right-2 rounded-full border px-2 py-1 text-[10px] font-medium shadow-sm backdrop-blur-sm ${
              isError
                ? 'border-rose-200/30 bg-rose-950/80 text-rose-100'
                : 'border-white/20 bg-black/75 text-white'
            }`}
          >
            {statusLabel}
          </div>
        )}
      </div>
    );
  }

  return (
    <div data-wait-response className="space-y-1 px-3 py-3 text-left text-neutral-900">
      {statusLabel ? (
        <div className={`pr-28 text-xs font-medium ${isError ? 'text-rose-600' : ''}`}>
          {statusLabel}
        </div>
      ) : null}
      {statusDetail ? (
        <div className="text-xs leading-relaxed text-neutral-600">{statusDetail}</div>
      ) : null}
    </div>
  );
});
WaitResponse.displayName = 'WaitResponse';
