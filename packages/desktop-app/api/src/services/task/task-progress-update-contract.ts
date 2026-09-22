import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { DurableTaskRuntimeStore } from './durable-task-runtime-store';
import { createHash } from 'node:crypto';

const DEFAULT_TASK_PROGRESS_INTERVAL_MS = 15 * 60 * 1000;
const MIN_TASK_PROGRESS_INTERVAL_MS = 1_000;

export type TaskProgressCheckpoint = {
  taskId: string;
  runId: string;
  interval: number;
  intervalMs: number;
  startedAt: number;
  dueAt: number;
  eventKey: string;
};

const readContextId = (
  context: ToolExecutionContext | undefined,
  key: 'taskId' | 'taskRunId'
): string => {
  const value = context?.metadata?.[key];
  return typeof value === 'string' ? value.trim() : '';
};

export const getTaskProgressIntervalMs = (): number => {
  const configured = Number(process.env.AGLIT_TASK_PROGRESS_UPDATE_INTERVAL_MS);
  if (Number.isFinite(configured) && configured >= MIN_TASK_PROGRESS_INTERVAL_MS) {
    return Math.floor(configured);
  }
  return DEFAULT_TASK_PROGRESS_INTERVAL_MS;
};

export const resolveTaskProgressCheckpoint = async (
  runtime: DurableTaskRuntimeStore,
  context: ToolExecutionContext | undefined,
  now = Date.now()
): Promise<TaskProgressCheckpoint | null> => {
  const contextTaskId = readContextId(context, 'taskId');
  const contextRunId = readContextId(context, 'taskRunId');
  const sessionId = context?.sessionId?.trim();
  const isEligibleRun = (
    run: Awaited<ReturnType<DurableTaskRuntimeStore['get']>>
  ): run is NonNullable<typeof run> =>
    Boolean(
      run &&
      (!contextTaskId || run.taskId === contextTaskId) &&
      (run.state === 'starting' || run.state === 'running') &&
      typeof run.startedAt === 'number'
    );

  let run = contextRunId ? await runtime.get(contextRunId) : null;
  if (!isEligibleRun(run) && sessionId) {
    const activeSessionRun = await runtime.getActiveBySessionId(sessionId);
    if (isEligibleRun(activeSessionRun)) run = activeSessionRun;
  }
  if (!isEligibleRun(run)) {
    return null;
  }
  const startedAt = run.startedAt;
  if (typeof startedAt !== 'number') return null;
  const taskId = run.taskId;
  const runId = run.id;

  const intervalMs = getTaskProgressIntervalMs();
  const interval = Math.floor((now - startedAt) / intervalMs);
  if (interval < 1) return null;

  const eventKey = `task-progress:${taskId}:${runId}:${interval}`;
  if (await runtime.getEvent(eventKey)) return null;

  return {
    taskId,
    runId,
    interval,
    intervalMs,
    startedAt,
    dueAt: startedAt + interval * intervalMs,
    eventKey,
  };
};

export const buildTaskProgressHint = (checkpoint: TaskProgressCheckpoint): string =>
  [
    '[CRITICAL: SPOKEN TASK UPDATE REQUIRED]',
    'You MUST call p1_system action="speak" now, before continuing work or sending a text-only update. Say one concise, useful status sentence. This is mandatory for delegated task acknowledgements, estimates, meaningful progress, and blockers; commentary text does not satisfy it. When fresh visual evidence materially shows the progress, inspect it first and include proof.imageAssetUri with the exact agent/session-scoped screenshot so the chat message and mobile notification show the same proof. Do not attach stale, ambient, irrelevant, blank, or uninspected images.',
    `taskId=${checkpoint.taskId} runId=${checkpoint.runId} interval=${checkpoint.interval}`,
    `startedAt=${checkpoint.startedAt} dueAt=${checkpoint.dueAt} cadenceMs=${checkpoint.intervalMs}`,
  ].join('\n');

export const buildTaskProgressContentEventKey = (input: {
  taskId: string;
  runId: string;
  interval: number;
  body: string;
}): string => {
  const normalizedBody = input.body.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
  const fingerprint = createHash('sha256').update(normalizedBody).digest('hex').slice(0, 24);
  // Interval is intentionally excluded. A new wall-clock interval is not progress, and including
  // it caused the same static todo snapshot to be pushed every 15 minutes for days. Scope the
  // fingerprint to the durable run so users only receive another update when its content changes;
  // a later run may still report the same meaningful checkpoint independently.
  return `task-progress-content:${input.taskId}:${input.runId}:${fingerprint}`;
};
