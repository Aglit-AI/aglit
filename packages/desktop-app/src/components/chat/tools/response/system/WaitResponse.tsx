import { memo, useEffect, useState } from 'react';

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

  return (
    <div className="flex h-[120px] flex-col items-center justify-center gap-2 text-center text-neutral-900">
      {stillWaiting ? (
        <>
          <div className="text-2xl font-semibold tabular-nums">{remaining}s</div>
          <div className="text-xs font-medium">Continuing automatically</div>
          <div className="text-[10px] text-neutral-500">
            Want a different approach? Send a follow-up.
          </div>
        </>
      ) : (
        <div className={`text-sm font-medium ${isError ? 'text-rose-600' : ''}`}>
          {isError
            ? 'Wait did not complete'
            : success
              ? `Continued after ${actualSeconds.toFixed(1)}s`
              : 'Continuing'}
        </div>
      )}
    </div>
  );
});
WaitResponse.displayName = 'WaitResponse';
