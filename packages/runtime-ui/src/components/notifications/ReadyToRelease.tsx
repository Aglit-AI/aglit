import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { executeTool } from '../../hooks/useToolsAPI';
import { primaryApprovalActionClass } from '../approvalActionStyles';
import { ConfirmDialog } from '../Dialog';

const platformNames = new Map([['mac', 'Mac'], ['windows', 'Windows'], ['ios', 'iOS'], ['android', 'Android']]);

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
  releaseComputer?: { deviceId: string; employeeId: string; name: string };
  canPromote?: boolean;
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
  warning?: string;
  releaseComputer?: { deviceId: string; employeeId: string; name: string };
};

export async function readReleaseCandidates(pipelines: ReleasePipeline[], scope: Pick<Parameters<typeof executeTool>[0], 'deviceId' | 'employeeId' | 'userInitiated' | 'source' | 'userHidden' | 'persistExecution'>, signal: AbortSignal) {
  let unavailable = false;
  const candidates = (await Promise.all(pipelines.map(async pipeline => {
    const owner = pipeline.releaseComputer;
    if (!owner || pipeline.canPromote !== true || pipeline.admissionHold || pipeline.status === 'configuration-error') return [];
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
        const result = await executeTool({ ...scope, deviceId: owner.deviceId, employeeId: owner.employeeId, toolName: 'p1_pipeline', signal,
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
        const lane = stage.slice(0, Math.max(0, stage.lastIndexOf('/')));
        const laneLabel = lane.split('/').map(part => platformNames.get(part) ?? part).join(' / ');
        const title = laneLabel && !node.name.toLowerCase().split(/\W+/).includes(lane.toLowerCase())
          ? laneLabel + ' / ' + node.name : node.name;
        return [{ key: JSON.stringify([pipeline.id, stage, entry.sourceCommit]),
          title: `${pipeline.name} · ${title}`, pipelineId: pipeline.id, runId: run.id, stage, commit: entry.sourceCommit,
          subject: entry.subject,
          warning: run.commands.some(command => command.status === 'failed' || command.status === 'interrupted')
            ? 'A workflow failed or was interrupted. Review its evidence before promoting.' : undefined,
          releaseComputer: owner, revision: pipeline.gateRevision ?? 0, recordedAt: entry.recordedAt }];
      }
      return [];
    });
  }))).flat();
  return { candidates: candidates.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)), unavailable };
}

export function sameReleaseCandidate(current: ReleaseCandidate, prior: ReleaseCandidate) {
  return current.key === prior.key && current.pipelineId === prior.pipelineId && current.runId === prior.runId &&
    current.stage === prior.stage && current.commit === prior.commit && current.revision === prior.revision &&
    Boolean(current.releaseComputer) && current.releaseComputer?.deviceId === prior.releaseComputer?.deviceId &&
    current.releaseComputer?.employeeId === prior.releaseComputer?.employeeId;
}

export function ReadyToRelease({ candidates, refreshing, onPromote, hrefFor, onOpen }: {
  candidates: ReleaseCandidate[];
  refreshing: boolean;
  hrefFor(candidate: ReleaseCandidate): string;
  onOpen(candidate: ReleaseCandidate): void;
  onPromote(candidate: ReleaseCandidate, requestId: string): Promise<void>;
}) {
  const [confirmation, setConfirmation] = useState<ReleaseCandidate[]>();
  const promote = useMutation({
    retry: false,
    mutationFn: async (selection: ReleaseCandidate[]) => {
      const completedByPipeline = new Map<string, number>();
      for (const [index, candidate] of selection.entries()) {
        const pipeline = JSON.stringify([candidate.releaseComputer?.deviceId, candidate.pipelineId]);
        const completed = completedByPipeline.get(pipeline) ?? 0;
        try {
          await onPromote({ ...candidate, revision: candidate.revision + completed }, crypto.randomUUID());
        } catch (error) {
          if (selection.length === 1) throw error;
          throw new Error(`${index} of ${selection.length} promotions confirmed. Stopped at ${candidate.title}. ${error instanceof Error ? error.message : 'Check the Pipeline before retrying.'}`);
        }
        completedByPipeline.set(pipeline, completed + 1);
      }
    },
  });
  const confirming = !refreshing && confirmation?.every(prior => candidates.some(candidate => sameReleaseCandidate(candidate, prior))) ? confirmation : undefined;
  const actionClass = `${primaryApprovalActionClass} min-h-11 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500`;
  const review = (selection: ReleaseCandidate[]) => { promote.reset(); setConfirmation(selection); };
  if (!candidates.length && !promote.isPending && !promote.isError) return null;

  return <section aria-label="Ready to release" className="rounded-2xl border border-[var(--aglit-color-border)]">
    <div className="flex items-center justify-between gap-3 px-3 pb-1 pt-3">
      <h3 className="text-sm font-semibold">Ready to release</h3>
      {candidates.length > 0 && <button type="button" className={actionClass} disabled={refreshing || promote.isPending}
        onClick={() => review(candidates)}>Promote All</button>}
    </div>
    <ul className="px-3">
      {candidates.map(candidate => (
        <li key={candidate.key} className="flex min-w-0 items-center gap-3 border-b border-[var(--aglit-color-border)] py-2.5 last:border-b-0">
          <a href={hrefFor(candidate)} onClick={event => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault(); onOpen(candidate);
          }} className="group min-w-0 flex-1 rounded-lg py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500">
            <p className="break-words text-sm font-medium group-hover:underline">
              {candidate.title}<ChevronRight size={14} aria-hidden="true" className="ml-1 inline text-[var(--aglit-color-secondary)]" />
            </p>
            <p className="mt-0.5 break-words text-xs text-[var(--aglit-color-secondary)]">
              <code title={candidate.commit} className="mr-2 whitespace-nowrap">{candidate.commit.slice(0, 8)}</code>
              {candidate.subject || 'No commit message'}
            </p>
            {candidate.warning && <p role="status" className="mt-1 break-words text-xs text-[var(--aglit-color-danger)]">{candidate.warning}</p>}
          </a>
          <button type="button" disabled={refreshing || promote.isPending}
            aria-label={`Promote ${candidate.title} at ${candidate.commit.slice(0, 8)}`}
            className={actionClass} onClick={() => review([candidate])}>
            {promote.isPending && promote.variables?.length === 1 && promote.variables[0].key === candidate.key ? 'Promoting…' : 'Promote'}
          </button>
        </li>
      ))}
    </ul>
    {promote.isPending && !candidates.length && <p role="status" className="px-3 pb-3 text-xs">Confirming promotion…</p>}
    {promote.isError && <p role="alert" className="px-3 pb-3 text-sm text-[var(--aglit-color-danger)]">{promote.error.message}</p>}
    {confirming && <ConfirmDialog isOpen title={confirming.length === 1 ? 'Promote this release?' : `Promote all ${confirming.length} releases?`}
      confirmText={confirming.length === 1 ? 'Promote' : 'Promote All'}
      message={confirming.map(candidate => <span key={candidate.key} className="mb-2 block break-words last:mb-0">
        {candidate.title} · {candidate.commit.slice(0, 8)}{candidate.subject ? ' · ' + candidate.subject : ''}
        {candidate.warning && <span className="block text-[var(--aglit-color-danger)]">{candidate.warning}</span>}
      </span>)}
      onClose={() => setConfirmation(undefined)} onConfirm={() => promote.mutate(confirming)} />}
  </section>;
}
