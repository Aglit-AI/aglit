// Dev swarm stress test result (scripts/dev/stress-dev-swarm.cjs), shown on the
// project page Setup tab.
export type StressPhase = { skipped?: string; passed?: boolean };
export type StressRun = {
  state: 'running' | 'passed' | 'failed' | 'unavailable'; started?: string; finished?: string; message?: string;
  report?: {
    swarm?: StressPhase & { agents?: number; rounds?: number; commits?: number; push_retries?: number; advances?: number;
      commit_p95_ms?: number | null; seconds?: number; invariants?: Record<string, boolean>; failures?: string[] };
    checkout?: StressPhase & { git_status_p95_ms?: number | null; advance_preview_p95_ms?: number | null; errors?: string[] };
    http?: StressPhase & { requests?: number; p95_ms?: number | null; errors?: number };
    host?: { cores?: number; max_load1?: number; min_free_percent?: number; stopped_early?: string | null };
  };
};
const invariantLabels: Record<string, string> = { converged: 'checkout caught up', checkout_matches_origin: 'checkout matches origin',
  clean: 'no leftover changes', every_edit_published: 'every edit published', no_stale_files: 'no stale files' };

export function StressResult({ run }: { run: StressRun }) {
  if (run.state === 'running') return <p role="status" className="text-[var(--aglit-color-secondary)]">Stress test running since {run.started ? new Date(run.started).toLocaleTimeString() : 'now'}…</p>;
  if (run.state === 'unavailable') return <p className="text-[var(--aglit-color-secondary)]">{run.message}</p>;
  const { swarm, checkout, http, host } = run.report ?? {};
  const tone = (phase?: StressPhase) => phase?.skipped ? 'text-[var(--aglit-color-secondary)]' : phase?.passed ? 'text-[var(--aglit-color-success)]' : 'text-[var(--aglit-color-danger)]';
  const mark = (phase?: StressPhase) => phase?.skipped ? 'Skipped' : phase?.passed ? 'Passed' : 'Failed';
  const failedInvariants = Object.entries(swarm?.invariants ?? {}).filter(([, ok]) => !ok).map(([key]) => invariantLabels[key] ?? key);
  return <div role="status" className="space-y-1 rounded-md bg-[var(--aglit-color-raised)] p-2">
    <p className="font-semibold">Stress test {run.state === 'passed' ? 'passed' : 'failed'}{run.finished ? ` · ${new Date(run.finished).toLocaleTimeString()}` : ''}</p>
    {run.message && <p className="text-[var(--aglit-color-danger)]">{run.message}</p>}
    {swarm && <p><span className={tone(swarm)}>{mark(swarm)}</span> · Swarm: {swarm.skipped ?? `${swarm.agents} agents × ${swarm.rounds} rounds, ${swarm.commits} commits, ${swarm.push_retries} push retries, ${swarm.advances} checkout advances, publish p95 ${swarm.commit_p95_ms ?? '—'} ms`}
      {failedInvariants.length > 0 && <span className="text-[var(--aglit-color-danger)]"> · broken: {failedInvariants.join(', ')}</span>}</p>}
    {swarm?.failures?.length ? <ul className="space-y-0.5 font-mono text-[11px]">{swarm.failures.map(failure => <li key={failure} className="break-all">{failure}</li>)}</ul> : null}
    {checkout && <p><span className={tone(checkout)}>{mark(checkout)}</span> · Checkout: {checkout.skipped ?? `git status p95 ${checkout.git_status_p95_ms ?? '—'} ms, sync preview p95 ${checkout.advance_preview_p95_ms ?? '—'} ms`}</p>}
    {http && <p><span className={tone(http)}>{mark(http)}</span> · Dev API: {http.skipped ?? `${http.requests} requests, p95 ${http.p95_ms ?? '—'} ms, ${http.errors} errors`}</p>}
    {host && <p className="text-[var(--aglit-color-secondary)]">Computer: load up to {host.max_load1} on {host.cores} cores, free memory down to {host.min_free_percent}%{host.stopped_early ? ` · stopped early (${host.stopped_early})` : ''}</p>}
  </div>;
}
