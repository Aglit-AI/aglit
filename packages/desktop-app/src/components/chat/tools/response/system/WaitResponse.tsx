import { memo } from 'react';

import { CheckCircle2, Clock } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Actual tool output format from wait-tool.ts */
interface WaitToolOutput {
  actualSeconds: number;
}

/** Response preview for p1_system_wait - shows how long the agent waited */
export const WaitResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const typedResult = extractTypedOutput<WaitToolOutput>(undefined, _meta);
  const success = !isError && typedResult !== null;
  const actualSeconds = typedResult?.actualSeconds ?? (args.seconds as number) ?? 5;

  return (
    <div className="flex items-center gap-1.5 text-black">
      {success ? (
        <CheckCircle2 size={12} className="text-black" />
      ) : (
        <Clock size={12} className="text-black" />
      )}
      <span className="font-medium text-[11px] text-black">
        {success ? `Waited ${actualSeconds.toFixed(1)}s` : 'Wait still pending or unavailable'}
      </span>
    </div>
  );
});
WaitResponse.displayName = 'WaitResponse';
