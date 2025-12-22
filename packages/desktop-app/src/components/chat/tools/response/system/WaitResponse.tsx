import { memo } from 'react';

import { CheckCircle2, Clock } from 'lucide-react';

import { ToolResponseProps, extractTypedOutput } from '../../shared';
import { KeyValueGrid } from '../../browserPreviewUtils';

/** Actual tool output format from wait-tool.ts */
interface WaitToolOutput {
  requestedSeconds: number;
  effectiveSeconds: number;
  actualSeconds: number;
  reason: string | null;
}

/** Response preview for p1_system_wait - shows how long the agent waited */
export const WaitResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const typedResult = extractTypedOutput<WaitToolOutput>(undefined, _meta);
  const result = extractTypedOutput<{ success?: boolean; waited?: number }>(
    _meta?.result,
    _meta
  );
  const success = !isError && typedResult !== null;

  const actualSeconds = typedResult?.actualSeconds ?? (args.seconds as number) ?? 5;
  const reason = typedResult?.reason || (args.reason as string | undefined);

  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${success ? 'text-emerald-300' : 'text-rose-300'}`}>
        {success ? <CheckCircle2 size={16} /> : <Clock size={16} />}
        <span className="font-medium">
          {success ? `Waited ${actualSeconds.toFixed(2)}s` : 'Wait failed'}
        </span>
      </div>
      {reason && (
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3">
          <div className="text-sm text-slate-400 italic">{reason}</div>
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: 'Success', value: result?.success ?? success },
          { label: 'Waited', value: result?.waited ?? actualSeconds },
        ]}
      />
    </div>
  );
});
WaitResponse.displayName = 'WaitResponse';
