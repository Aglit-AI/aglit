import { memo } from 'react';

import { CheckCircle2, Clock } from 'lucide-react';

import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Actual tool output format from wait-tool.ts */
interface WaitToolOutput {
  actualSeconds?: number;
  waitedSeconds?: number;
  requestedSeconds?: number;
  effectiveSeconds?: number;
  isExecuting?: boolean;
  timedOut?: boolean;
}

/** Response preview for p1_system_wait - shows how long the agent waited */
export const WaitResponse = memo(({ args, result, isError, _meta }: ToolResponseProps) => {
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
  const success = !isError && !stillWaiting && actualSeconds !== null;
  const label = isError
    ? 'Wait did not complete'
    : stillWaiting
      ? 'Still waiting'
      : success
        ? `Waited ${actualSeconds.toFixed(1)}s`
        : requestedSeconds !== null
          ? `Waiting ${requestedSeconds.toFixed(1)}s`
          : 'Waiting';

  return (
    <div className="text-black">
      <ToolPreviewHeader
        icon={success ? <CheckCircle2 size={12} /> : <Clock size={12} />}
        title={label}
        tone={isError ? 'error' : success ? 'success' : 'warning'}
      />
      {requestedSeconds !== null && actualSeconds !== null ? (
        <div className="mt-0.5 text-[10px] text-black/65">
          Requested {requestedSeconds.toFixed(1)}s · elapsed {actualSeconds.toFixed(1)}s
        </div>
      ) : null}
    </div>
  );
});
WaitResponse.displayName = 'WaitResponse';
