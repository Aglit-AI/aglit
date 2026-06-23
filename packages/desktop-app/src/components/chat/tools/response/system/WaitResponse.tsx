import { memo } from 'react';

import { CheckCircle2, Clock } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Actual tool output format from wait-tool.ts */
interface WaitToolOutput {
  actualSeconds?: number;
  requestedSeconds?: number;
  effectiveSeconds?: number;
}

/** Response preview for p1_system_wait - shows how long the agent waited */
export const WaitResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const typedResult = extractTypedOutput<WaitToolOutput>(undefined, _meta);
  const actualSeconds = typeof typedResult?.actualSeconds === 'number' ? typedResult.actualSeconds : null;
  const requestedSeconds =
    typeof typedResult?.effectiveSeconds === 'number'
      ? typedResult.effectiveSeconds
      : typeof typedResult?.requestedSeconds === 'number'
        ? typedResult.requestedSeconds
        : typeof args.seconds === 'number'
          ? args.seconds
          : null;
  const success = !isError && actualSeconds !== null;
  const label = isError
    ? 'Wait did not complete'
    : success
      ? `Waited ${actualSeconds.toFixed(1)}s`
      : requestedSeconds !== null
        ? `Waiting ${requestedSeconds.toFixed(1)}s`
        : 'Waiting';

  return (
    <div className="flex items-center gap-1.5 text-black">
      {success ? (
        <CheckCircle2 size={12} className="text-black" />
      ) : (
        <Clock size={12} className="text-black" />
      )}
      <span className="font-medium text-[11px] text-black">
        {label}
      </span>
    </div>
  );
});
WaitResponse.displayName = 'WaitResponse';
