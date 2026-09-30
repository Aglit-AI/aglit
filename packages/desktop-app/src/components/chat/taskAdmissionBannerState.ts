export type TaskAdmissionBannerState = {
  visible: boolean;
  title: string;
  description?: string;
  kind?: 'queued' | 'paused' | 'retrying' | 'continuing';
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
  retryingAfterFailure,
  hasPreviousRun,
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
  retryingAfterFailure?: boolean;
  hasPreviousRun?: boolean;
  pauseReason?: string | null;
  pausedBy?: string | null;
}): TaskAdmissionBannerState => {
  const normalizedStatus = executionStatus?.trim().toLowerCase();
  const normalizedTaskStatus = taskStatus?.trim().toLowerCase();
  const normalizedPauseReason = pauseReason?.trim();
  const normalizedPausedBy = pausedBy?.trim();
  const basePausedDescription = normalizedPauseReason
    ? /[.!?]$/.test(normalizedPauseReason)
      ? normalizedPauseReason
      : `${normalizedPauseReason}.`
    : 'This task was interrupted.';
  const pausedDescription = `${normalizedPausedBy ? `Paused by ${normalizedPausedBy}. ` : ''}${basePausedDescription} Send a message here to continue.`;
  if (awaitingClarification) {
    return { visible: false, title: '' };
  }
  // Older runtimes recorded provider completion as a pause before the task's
  // final response was persisted. That release reason is not a user-facing wait.
  if (normalizedPauseReason === 'respond_to_user completed') {
    return { visible: false, title: '' };
  }
  // The task record is authoritative for explicit pauses and terminal states.
  // Session and durable admission state can lag behind those transitions.
  if (
    taskPaused ||
    normalizedTaskStatus === 'paused' ||
    (normalizedTaskStatus && TERMINAL_TASK_STATUSES.has(normalizedTaskStatus))
  ) {
    return { visible: false, title: '' };
  }
  if (normalizedStatus === 'interrupted') {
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
  if (paused || normalizedStatus === 'paused') return { visible: false, title: '' };
  if (!queued) {
    return { visible: false, title: '' };
  }
  if (retryingAfterFailure) {
    return {
      visible: true,
      title: 'Task waiting to continue',
      description: 'A previous attempt ran into an issue. Send a message here to continue.',
      kind: 'retrying',
    };
  }
  if (hasPreviousRun) {
    return {
      visible: true,
      title: 'Task waiting to continue',
      description: 'This task has already started. Send a message here to continue.',
      kind: 'continuing',
    };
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
