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
    <div className="flex items-center gap-1.5">
      {success ? (
        <CheckCircle2 size={12} className="text-emerald-300" />
      ) : (
        <Clock size={12} className="text-rose-300" />
      )}
      <span className={`font-medium text-[11px] ${success ? 'text-emerald-300' : 'text-rose-300'}`}>
        {success ? `Waited ${actualSeconds.toFixed(1)}s` : 'Wait failed'}
      </span>
    </div>
  );
});
WaitResponse.displayName = 'WaitResponse';
