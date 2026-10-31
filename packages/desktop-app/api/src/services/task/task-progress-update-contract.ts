import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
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
  now = Date.now(),
  includeInitialSpeak = false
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
  const initialEventKey = `task-progress:${taskId}:${runId}:0`;
  const elapsedInterval = Math.floor((now - startedAt) / intervalMs);
  // A retained start claim prevents duplicate delivery when the marker write fails.
  // Once progress is due, do not let the missing marker pin every speak to interval zero.
  const initialSpeak =
    includeInitialSpeak &&
    !(await runtime.getEvent(initialEventKey)) &&
    (elapsedInterval < 1 ||
      !(await runtime.getEvent(`task-start-speak:${taskId}:${runId}`)));
  const interval = initialSpeak ? 0 : elapsedInterval;
  if (interval < 1 && !initialSpeak) return null;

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
