import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { executeTool } from '../../hooks/useToolsAPI';
import { primaryApprovalActionClass } from '../approvalActionStyles';
import { ConfirmDialog } from '../Dialog';

type CandidateRecord = {
  sourceCommit: string;
  subject?: string;
  runId: string;
  recordedAt: string;
  deployments?: unknown[];
};

type PipelineRun = {
  id: string;
  sourceCommit: string;
  configRevision: string;
  imported?: boolean;
  historicalOnly?: boolean;
  completedAt?: string;
  cancelRequestedAt?: string;
  nodes: { key: string; name: string; manualApproval?: boolean; workflow?: boolean }[];
  commands: {
    key: string; status: string; attempts: unknown[]; waitReason?: string;
    cancelRequestedAt?: string; retryAt?: string; capacityRetryAt?: string; repair?: unknown; resourceBlockage?: unknown;
  }[];
  promotions?: Record<string, { runId: string; sourceCommit: string; configRevision: string }>;
};

export type ReleasePipeline = {
  id: string;
  name: string;
  status?: string;
  admissionHold?: string;
  activeRunId?: string;
  openRunIds?: string[];
  currentRun?: PipelineRun;
  stageCandidates?: Record<string, CandidateRecord[]>;
  gates?: Record<string, boolean>;
  gateRevision?: number;
};

export type ReleaseCandidate = {
  key: string;
  title: string;
  pipelineId: string;
  runId: string;
  stage: string;
  commit: string;
  subject?: string;
  revision: number;
  recordedAt: string;
};

export async function readReleaseCandidates(pipelines: ReleasePipeline[], scope: Pick<Parameters<typeof executeTool>[0], 'deviceId' | 'employeeId' | 'userInitiated' | 'source' | 'userHidden' | 'persistExecution'>, signal: AbortSignal) {
  let unavailable = false;
  const candidates = (await Promise.all(pipelines.map(async pipeline => {
    if (pipeline.admissionHold || pipeline.status === 'configuration-error') return [];
    const open = new Set(pipeline.openRunIds ?? (pipeline.activeRunId ? [pipeline.activeRunId] : []));
    const indexed = Object.entries(pipeline.stageCandidates ?? {}).flatMap(([stage, entries]) =>
      pipeline.gates?.[stage] === false
        ? entries.filter(entry => !entry.deployments?.length).map(entry => ({ stage, entry }))
        : []);
    const runIds = new Set(indexed.map(({ entry }) => entry.runId).filter(id => open.has(id)));
    if (pipeline.currentRun && open.has(pipeline.currentRun.id) &&
        indexed.some(({ entry }) => entry.sourceCommit === pipeline.currentRun?.sourceCommit)) runIds.add(pipeline.currentRun.id);

    const runs = await Promise.all([...runIds].map(async runId => {
      if (pipeline.currentRun?.id === runId) return pipeline.currentRun;
      try {
        const result = await executeTool({ ...scope, toolName: 'p1_pipeline', signal,
          args: { action: 'get_run', pipelineId: pipeline.id, runId }, x_aglit_ai_tool_reason: 'Read a pending release run' });
        const run = result.data as PipelineRun | undefined;
        if (result.success && !result.isError && !result.deferred && run?.id === runId) return run;
      } catch {
        signal.throwIfAborted();
      }
      unavailable = true;
      return undefined;
    }));
    return indexed.flatMap(({ stage, entry }): ReleaseCandidate[] => {
      const matchingRuns = runs.filter((run): run is PipelineRun => run?.sourceCommit === entry.sourceCommit);
      if (matchingRuns.some(run => {
        const promotion = run.promotions?.[stage];
        return promotion && promotion.runId === run.id && promotion.sourceCommit === run.sourceCommit &&
          promotion.configRevision === run.configRevision;
      })) return [];
      for (const run of matchingRuns) {
        if (run.completedAt || run.cancelRequestedAt || run.imported || run.historicalOnly) continue;
        const node = run.nodes.find(value => value.key === stage);
        const command = run.commands.find(value => value.key === stage);
        if (node?.manualApproval !== true || node.workflow || command?.status !== 'pending' || command.attempts.length ||
            command.cancelRequestedAt || command.retryAt || command.capacityRetryAt || command.repair || command.resourceBlockage ||
            (entry.runId !== run.id && command.waitReason !== 'Awaiting manual approval')) continue;
        return [{ key: JSON.stringify([pipeline.id, stage, entry.sourceCommit]),
          title: `${pipeline.name} · ${node.name}`, pipelineId: pipeline.id, runId: run.id, stage, commit: entry.sourceCommit,
          subject: entry.subject, revision: pipeline.gateRevision ?? 0, recordedAt: entry.recordedAt }];
      }
      return [];
    });
  }))).flat();
  return { candidates: candidates.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)), unavailable };
}

export function ReadyToRelease({ candidates, refreshing, onPromote }: {
  candidates: ReleaseCandidate[];
  refreshing: boolean;
  onPromote(candidate: ReleaseCandidate, requestId: string): Promise<void>;
}) {
  const [confirmation, setConfirmation] = useState<ReleaseCandidate>();
  const promote = useMutation({
    mutationFn: (candidate: ReleaseCandidate) => onPromote(candidate, crypto.randomUUID()),
  });
  const confirming = confirmation && candidates.find(candidate => candidate.key === confirmation.key &&
    candidate.runId === confirmation.runId && candidate.revision === confirmation.revision);
  if (!candidates.length && !promote.isPending && !promote.isError) return null;

  return <section aria-label="Ready to release" className="rounded-2xl border border-[var(--aglit-color-border)]">
    <h3 className="px-3 pb-1 pt-3 text-sm font-semibold">Ready to release</h3>
    <ul className="px-3">
      {candidates.map(candidate => (
        <li key={candidate.key} className="flex min-w-0 items-center gap-3 border-b border-[var(--aglit-color-border)] py-2.5 last:border-b-0">
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-medium">{candidate.title}</p>
            <p className="mt-0.5 break-words text-xs text-[var(--aglit-color-secondary)]">
              <code title={candidate.commit} className="mr-2 whitespace-nowrap">{candidate.commit.slice(0, 8)}</code>
              {candidate.subject || 'No commit message'}
            </p>
          </div>
          <button type="button" disabled={refreshing || promote.isPending}
            aria-label={`Promote ${candidate.title} at ${candidate.commit.slice(0, 8)}`}
            className={`${primaryApprovalActionClass} min-h-11 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500`}
            onClick={() => { promote.reset(); setConfirmation(candidate); }}>
            {promote.isPending && promote.variables?.key === candidate.key ? 'Promoting…' : 'Promote'}
          </button>
        </li>
      ))}
    </ul>
    {promote.isPending && !candidates.length && <p role="status" className="px-3 pb-3 text-xs">Confirming promotion…</p>}
    {promote.isError && <p role="alert" className="px-3 pb-3 text-sm text-[var(--aglit-color-danger)]">{promote.error.message}</p>}
    {confirming && <ConfirmDialog isOpen title="Promote this release?" confirmText="Promote"
      message={`${confirming.title} · ${confirming.commit.slice(0, 8)}${confirming.subject ? ' · ' + confirming.subject : ''}`}
      onClose={() => setConfirmation(undefined)} onConfirm={() => promote.mutate(confirming)} />}
  </section>;
}
