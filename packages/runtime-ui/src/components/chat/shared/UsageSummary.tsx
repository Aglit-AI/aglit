import type { SessionModelUsage } from '@aglit-ai/types';

export const formatUsageCost = (cost: number | null) =>
  cost == null ? 'Unavailable' : cost > 0 && cost < 0.0001 ? '< $0.0001' :
    new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })
      .format(cost);

export function UsageSummary({ title, usage }: { title: string; usage: SessionModelUsage }) {
  const metrics = [
    ['Input tokens', usage.inputTokens.toLocaleString()],
    ['Output tokens', usage.outputTokens.toLocaleString()],
    ['Cached input tokens', usage.cachedInputTokens?.toLocaleString() ?? 'Not reported'],
    ['Estimated cost (USD)', formatUsageCost(usage.estimatedCostUsd)],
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

  return (
    <section className="min-w-0 rounded-lg border border-border p-3" aria-label={title}>
      <h3 className="text-sm font-semibold">{title}</h3>
      <dl className="mt-2 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
        {metrics.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
    </section>
  );
}
