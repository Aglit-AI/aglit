import type { SessionModelUsage } from '@aglit-ai/types';
import { ChevronDown } from 'lucide-react';
import { isModelCostVisible } from '../../../config/modelCostVisibility';

export const formatUsageCost = (cost: number | null) =>
  cost == null ? 'Unavailable' : cost > 0 && cost < 0.0001 ? '< $0.0001' :
    new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })
      .format(cost);

const compactNumber = (value: number) =>
  new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

/** One settings row: a short token/cost summary that expands into the full breakdown. */
export function UsageSummary({ title, usage }: { title: string; usage: SessionModelUsage }) {
  const showCost = isModelCostVisible();
  const metrics = [
    ['Input tokens', usage.inputTokens.toLocaleString()],
    ['Output tokens', usage.outputTokens.toLocaleString()],
    ['Cached input tokens', usage.cachedInputTokens?.toLocaleString() ?? 'Not reported'],
    ...(showCost ? [['Estimated cost (USD)', formatUsageCost(usage.estimatedCostUsd)]] : []),
    ...(usage.turns == null ? [] : [['Turns', usage.turns.toLocaleString()]]),
    ...(usage.questions == null ? [] : [['Questions', usage.questions.toLocaleString()]]),
    ...(usage.failedTurns == null ? [] : [['Failed turns', usage.failedTurns.toLocaleString()]]),
    ...(usage.stuckIncidents == null ? [] : [['Stuck incidents', usage.stuckIncidents.toLocaleString()]]),
    ...(usage.toolCalls == null ? [] : [['Tool calls', usage.toolCalls.toLocaleString()]]),
    ...(usage.failedToolCalls == null ? [] : [['Failed tool calls', usage.failedToolCalls.toLocaleString()]]),
    ...(usage.approvalsRequested == null ? [] : [['Approvals requested', usage.approvalsRequested.toLocaleString()]]),
    ...(usage.approvalsApproved == null ? [] : [['Approvals approved', usage.approvalsApproved.toLocaleString()]]),
    ...(usage.approvalsRejected == null ? [] : [['Approvals rejected', usage.approvalsRejected.toLocaleString()]]),
  ];
  const summary = [
    `${compactNumber(usage.inputTokens)} in`,
    `${compactNumber(usage.outputTokens)} out`,
    ...(showCost && usage.estimatedCostUsd != null ? [formatUsageCost(usage.estimatedCostUsd)] : []),
  ].join(' · ');

  return (
    <details className="group min-w-0 p-3" aria-label={title}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-xs [&::-webkit-details-marker]:hidden">
        <span className="font-semibold text-neutral-950">{title}</span>
        <span className="flex min-w-0 items-center gap-1 text-neutral-500 tabular-nums">
          <span className="truncate">{summary}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" aria-hidden />
        </span>
      </summary>
      <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1.5 text-[11px] sm:grid-cols-2">
        {metrics.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="text-neutral-500">{label}</dt>
            <dd className="tabular-nums text-neutral-950">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
