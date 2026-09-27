export type TaskAdmissionBannerState = {
  visible: boolean;
  title: string;
  description?: string;
  kind?: 'queued' | 'paused';
};

const TERMINAL_TASK_STATUSES = new Set([
  'completed',
  'complete',
  'done',
  'finished',
  'ended',
  'succeeded',
  'failed',
  'failure',
  'cancelled',
  'canceled',
]);

export const resolveTaskAdmissionBannerState = ({
  executionStatus,
  taskStatus,
  taskPaused,
  queued,
  paused,
  awaitingClarification,
  blockedForCapacity,
  blockedForResource,
  pauseReason,
  pausedBy,
}: {
  executionStatus?: string | null;
  taskStatus?: string | null;
  taskPaused?: boolean;
  queued: boolean;
  paused: boolean;
  awaitingClarification: boolean;
  blockedForCapacity: boolean;
  blockedForResource: boolean;
  pauseReason?: string | null;
  pausedBy?: string | null;
}): TaskAdmissionBannerState => {
  const normalizedStatus = executionStatus?.trim().toLowerCase();
  const normalizedTaskStatus = taskStatus?.trim().toLowerCase();
  const normalizedPauseReason = pauseReason?.trim();
  const normalizedPausedBy = pausedBy?.trim();
  const basePausedDescription =
    normalizedPauseReason ||
    'This task is paused and can continue when an employee runtime is available.';
  const pausedDescription = normalizedPausedBy
    ? `Paused by ${normalizedPausedBy}. ${basePausedDescription}`
    : basePausedDescription;
  if (awaitingClarification) {
    return { visible: false, title: '' };
  }
  // Older runtimes recorded provider completion as a pause before the task's
  // final response was persisted. That release reason is not a user-facing wait.
  if (normalizedPauseReason === 'respond_to_user completed') {
    return { visible: false, title: '' };
  }
  // The task record is authoritative once the task has reached a terminal
  // state. Session and durable admission state can lag behind completion and
  // must not leave a stale paused card mounted in the finished conversation.
  if (normalizedTaskStatus && TERMINAL_TASK_STATUSES.has(normalizedTaskStatus)) {
    return { visible: false, title: '' };
  }
  if (normalizedStatus === 'paused' || normalizedStatus === 'interrupted') {
    return {
      visible: true,
      title: 'Task paused',
      description: pausedDescription,
      kind: 'paused',
    };
  }
  // Pausing a task intentionally stops/cancels its provider run. The task record
  // remains authoritative for that transition so the paused banner survives the
  // terminal execution status.
  if (taskPaused && (normalizedStatus === 'stopped' || normalizedStatus === 'cancelled')) {
    return {
      visible: true,
      title: 'Task paused',
      description: pausedDescription,
      kind: 'paused',
    };
  }
  // The chat execution stream is authoritative once work has moved beyond
  // admission. Polled task-run state can briefly remain `waiting`/`starting`.
  if (normalizedStatus && normalizedStatus !== 'queued') {
    return { visible: false, title: '' };
  }
  if (paused) {
    return {
      visible: true,
      title: 'Task paused',
      description: pausedDescription,
      kind: 'paused',
    };
  }
  if (!queued) {
    return { visible: false, title: '' };
  }
  return {
    visible: true,
    title: blockedForCapacity
      ? 'Waiting for an employee task slot'
      : blockedForResource
        ? 'Waiting for a required device resource'
        : 'Queued for employee runtime admission',
    description: 'This task has not started yet.',
    kind: 'queued',
  };
};
