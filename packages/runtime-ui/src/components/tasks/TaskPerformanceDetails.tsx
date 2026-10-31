type TaskPerformanceDetailsProps = {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens?: number | null;
  elapsedLabel: string | null;
  activeLabel?: string | null;
  usageComplete: boolean;
  score: number | null;
  evaluatorName?: string | null;
};

const tokenLabel = (value: number | null | undefined): string =>
  typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString() : '—';

/** Compact task details; totals, durations and score come from persisted backend measurements. */
export function TaskPerformanceDetails({
  inputTokens,
  outputTokens,
  cachedInputTokens,
  elapsedLabel,
  activeLabel,
  usageComplete,
  score,
  evaluatorName,
}: TaskPerformanceDetailsProps) {
  return (
    <div className="space-y-1.5 border-t border-neutral-100 pt-2 text-[11px] leading-4 text-slate-500">
      <dl className="flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
        <div className="flex gap-1">
          <dt>Input</dt>
          <dd className="font-medium text-slate-700">{tokenLabel(inputTokens)}</dd>
        </div>
        <div className="flex gap-1">
          <dt>Output</dt>
          <dd className="font-medium text-slate-700">{tokenLabel(outputTokens)}</dd>
        </div>
        <div className="flex gap-1">
          <dt>Elapsed</dt>
          <dd className="font-medium text-slate-700">{elapsedLabel ?? '—'}</dd>
        </div>
        {activeLabel ? (
          <div className="flex gap-1">
            <dt>Active</dt>
            <dd className="font-medium text-slate-700">{activeLabel}</dd>
          </div>
        ) : null}
      </dl>
      {typeof cachedInputTokens === 'number' ? (
        <p>{tokenLabel(cachedInputTokens)} input tokens cached</p>
      ) : null}
      {!usageComplete ? <p>Token usage incomplete</p> : null}
      <p>
        <span className="font-medium text-slate-700">
          {typeof score === 'number' && Number.isFinite(score)
            ? `${score.toFixed(1)}/100`
            : 'Not scored'}
        </span>
        {evaluatorName ? ` · ${evaluatorName}’s self-evaluation` : ' · Manager self-evaluation'}
      </p>
    </div>
  );
}
