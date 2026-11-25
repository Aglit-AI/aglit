import { hasFutureTaskRun } from '../tasks/taskTriggerActivity';

export type TaskAdmissionBannerState = {
  visible: boolean;
  title: string;
  description?: string;
  kind?: 'not-started' | 'queued' | 'paused' | 'retrying' | 'continuing' | 'scheduled' | 'failed';
};

/** Display an absolute run time in the viewer's locale and timezone. */
export const formatNextRunLocalTime = (nextRunAt: string): string =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(nextRunAt));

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

const EXECUTING_CHAT_STATUSES = new Set(['running', 'resuming', 'blocked']);
const FINISHED_CHAT_STATUSES = new Set(['completed', 'complete', 'succeeded', 'ended']);

/**
 * The chat is executing right now. `resolveTaskAdmissionBannerState` shows nothing for
 * these statuses whatever the task, its runs or capacity say, so nothing needs reading.
 */
export const chatExecutionHidesTaskAdmission = (executionStatus?: string | null): boolean =>
  EXECUTING_CHAT_STATUSES.has(executionStatus?.trim().toLowerCase() ?? '');

/** A closed task shows no admission state and stays closed until this chat runs again. */
export const isTerminalTaskAdmissionStatus = (taskStatus?: string | null): boolean =>
  TERMINAL_TASK_STATUSES.has(taskStatus?.trim().toLowerCase() ?? '');

/**
 * Whether the task's runs, durable state and capacity can change what
 * `resolveTaskAdmissionBannerState` returns. When this is false the task record alone
 * already proves the banner is hidden. Keep in step with that function.
 */
export const taskAdmissionNeedsRunDetail = ({
  executionStatus,
  userStopped,
  awaitingClarification,
  taskStatus,
  nextRunAt,
  now = Date.now(),
}: {
  executionStatus?: string | null;
  userStopped?: boolean;
  awaitingClarification?: boolean;
  taskStatus?: string | null;
  nextRunAt?: string | null;
  now?: number;
}): boolean => {
  if (userStopped || awaitingClarification) return false;
  const normalizedTaskStatus = taskStatus?.trim().toLowerCase();
  if (normalizedTaskStatus === 'paused' || isTerminalTaskAdmissionStatus(normalizedTaskStatus)) {
    return false;
  }
  const normalizedStatus = executionStatus?.trim().toLowerCase();
  if (!normalizedStatus || ['queued', 'interrupted', 'unfinished'].includes(normalizedStatus)) {
    return true;
  }
  // Any other chat status hides the banner, except a finished turn between scheduled runs.
  return (
    normalizedTaskStatus === 'active' &&
    hasFutureTaskRun(nextRunAt, now) &&
    FINISHED_CHAT_STATUSES.has(normalizedStatus)
  );
};

// Only use activity that the backend bound to this exact task-run session.
export const resolveTaskAdmissionRunActivity = ({
  activity,
  runSessionId,
  sessionId,
}: {
  activity: Record<string, unknown>;
  runSessionId?: unknown;
  sessionId?: string | null;
}): { providerOwnerPresent: boolean; hasStartedRun: boolean } => {
  const matchesSession =
    typeof runSessionId === 'string' &&
    runSessionId.length > 0 &&
    activity.status === 'available' &&
    activity.session_id === runSessionId &&
    (!sessionId || sessionId === runSessionId);
  if (!matchesSession) return { providerOwnerPresent: false, hasStartedRun: false };
  const providerOwnerPresent = activity.provider_owner_present === true;
  const hasAssistantActivity =
    Array.isArray(activity.messages) &&
    activity.messages.some(
      message =>
        message &&
        typeof message === 'object' &&
        (message as { role?: unknown }).role === 'assistant'
    );
  const hasToolActivity = Array.isArray(activity.tools) && activity.tools.length > 0;
  return {
    providerOwnerPresent,
    hasStartedRun: providerOwnerPresent || hasAssistantActivity || hasToolActivity,
  };
};

export const resolveTaskAdmissionBannerState = ({
  executionStatus,
  userStopped,
  admissionState,
  latestRunStatus,
  nextRunAt,
  hasRun,
  taskStatus,
  taskPaused,
  queued,
  paused,
  awaitingClarification,
  blockedForCapacity,
  blockedForResource,
  retryingAfterFailure,
  hasPreviousRun,
  hasStartedRun,
  providerOwnerPresent,
  pauseReason,
  pausedBy,
  now = Date.now(),
}: {
  executionStatus?: string | null;
  userStopped?: boolean;
  admissionState?: string | null;
  latestRunStatus?: string | null;
  nextRunAt?: string | null;
  scheduleTimezone?: string | null;
  hasRun?: boolean;
  taskStatus?: string | null;
  taskPaused?: boolean;
  queued: boolean;
  paused: boolean;
  awaitingClarification: boolean;
  blockedForCapacity: boolean;
  blockedForResource: boolean;
  retryingAfterFailure?: boolean;
  hasPreviousRun?: boolean;
  hasStartedRun?: boolean;
  providerOwnerPresent?: boolean;
  pauseReason?: string | null;
  pausedBy?: string | null;
  now?: number;
}): TaskAdmissionBannerState => {
  const normalizedStatus = executionStatus?.trim().toLowerCase();
  const normalizedTaskStatus = taskStatus?.trim().toLowerCase();
  const normalizedPauseReason = pauseReason?.trim();
  const normalizedPausedBy = pausedBy?.trim();
  const basePausedDescription = normalizedPauseReason
    ? /[.!?]$/.test(normalizedPauseReason)
      ? normalizedPauseReason
      : `${normalizedPauseReason}.`
    : normalizedStatus === 'unfinished'
      ? 'The last turn ended with todos still open.'
      : 'This task was interrupted.';
  const pausedDescription = `${normalizedPausedBy ? `Paused by ${normalizedPausedBy}. ` : ''}${basePausedDescription} Send a message here to continue.`;
  // A user stop is already acknowledged by the chat controls. Polled task state
  // and the generic interrupted execution status can lag behind that action.
  if (userStopped || awaitingClarification) {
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
  // Durable admission can remain waiting while a continuing provider already owns the session.
  if (providerOwnerPresent) return { visible: false, title: '' };
  // Failed admission must not look like unstarted or scheduled work.
  if (
    (!normalizedStatus || ['queued', 'failed', 'interrupted', 'unfinished'].includes(normalizedStatus)) &&
    (admissionState === 'failed' || (latestRunStatus === 'failed' && !queued))
  ) {
    return { visible: false, title: '' };
  }
  if (normalizedStatus === 'interrupted' || normalizedStatus === 'unfinished') {
    return {
      visible: true,
      title: 'Task paused',
      description: pausedDescription,
      kind: 'paused',
    };
  }
  // The chat execution stream is authoritative once work has moved beyond
  // admission. Polled task-run state can briefly remain `waiting`/`starting`.
  const betweenScheduledRuns =
    normalizedTaskStatus === 'active' &&
    !queued &&
    hasFutureTaskRun(nextRunAt, now) &&
    Boolean(
      normalizedStatus && ['completed', 'complete', 'succeeded', 'ended'].includes(normalizedStatus)
    );
  if (normalizedStatus && normalizedStatus !== 'queued' && !betweenScheduledRuns) {
    return { visible: false, title: '' };
  }
  if (paused || normalizedStatus === 'paused') return { visible: false, title: '' };
  if (!queued) {
    if (normalizedTaskStatus === 'active' && nextRunAt && hasFutureTaskRun(nextRunAt, now)) {
      const formattedStart = formatNextRunLocalTime(nextRunAt);
      return {
        visible: true,
        title: 'Scheduled task',
        description: 'Next run: ' + formattedStart + '.',
        kind: 'scheduled',
      };
    }
    if (hasRun === false && normalizedTaskStatus && !hasStartedRun) {
      return {
        visible: true,
        title: 'Task has not started yet',
        description: 'Send a message here to start this task.',
        kind: 'not-started',
      };
    }
    return { visible: false, title: '' };
  }
  if (retryingAfterFailure) {
    return {
      visible: true,
      title: 'Task waiting to continue',
      description: 'A previous attempt ran into an issue. This task is queued to retry.',
      kind: 'retrying',
    };
  }
  if (hasPreviousRun || hasStartedRun || (!blockedForCapacity && !blockedForResource)) {
    return { visible: false, title: '' };
  }
  return {
    visible: true,
    title: blockedForCapacity ? 'Waiting for employee availability' : 'Waiting for the device',
    kind: 'queued',
  };
};
