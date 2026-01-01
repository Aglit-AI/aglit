import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CheckCircle2, Clock } from 'lucide-react';

import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Actual tool output format from wait-tool.ts */
interface WaitToolOutput {
  requestedSeconds: number;
  effectiveSeconds: number;
  actualSeconds: number;
  reason: string | null;
}

/** Response preview for p1_system_wait - shows how long the agent waited */
export const WaitResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const typedResult = extractTypedOutput<WaitToolOutput>(undefined, _meta);
  const result = extractTypedOutput<{ success?: boolean; waited?: number }>(_meta?.result, _meta);
  const success = !isError && typedResult !== null;

  const actualSeconds = typedResult?.actualSeconds ?? (args.seconds as number) ?? 5;
  const reason = typedResult?.reason || (args.x_aglit_tool_reason as string | undefined);

  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${success ? 'text-emerald-300' : 'text-rose-300'}`}>
        {success ? <CheckCircle2 size={16} /> : <Clock size={16} />}
        <span className="font-medium">
          {success
            ? t('toolResponse.waited', { seconds: actualSeconds.toFixed(2) })
            : t('toolResponse.waitFailed')}
        </span>
      </div>
      {reason && (
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3">
          <div className="text-sm text-slate-400 italic">{reason}</div>
        </div>
      )}
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: result?.success ?? success },
          { label: t('toolResponse.labels.waited'), value: result?.waited ?? actualSeconds },
        ]}
      />
    </div>
  );
});
WaitResponse.displayName = 'WaitResponse';
