export type TaskAdmissionBannerState = {
  visible: boolean;
  title: string;
  description?: string;
  kind?: 'not-started' | 'queued' | 'paused' | 'retrying' | 'continuing' | 'scheduled' | 'failed';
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
  scheduleTimezone,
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
    (!normalizedStatus || ['queued', 'failed', 'interrupted'].includes(normalizedStatus)) &&
    (admissionState === 'failed' || (latestRunStatus === 'failed' && !queued))
  ) {
    return {
      visible: true,
      title: hasStartedRun ? 'Task attempt failed' : 'Task could not start',
      description: 'Review the failed attempt before requesting another run.',
      kind: 'failed',
    };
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
  const betweenScheduledRuns =
    normalizedTaskStatus === 'active' &&
    !queued &&
    Boolean(nextRunAt && Number.isFinite(Date.parse(nextRunAt))) &&
    Boolean(
      normalizedStatus && ['completed', 'complete', 'succeeded', 'ended'].includes(normalizedStatus)
    );
  if (normalizedStatus && normalizedStatus !== 'queued' && !betweenScheduledRuns) {
    return { visible: false, title: '' };
  }
  if (paused || normalizedStatus === 'paused') return { visible: false, title: '' };
  if (!queued) {
    if (normalizedTaskStatus === 'active' && nextRunAt && Number.isFinite(Date.parse(nextRunAt))) {
      let formattedStart: string;
      let displayTimezone = scheduleTimezone?.trim() || 'UTC';
      try {
        formattedStart = new Intl.DateTimeFormat('en-US', {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: displayTimezone,
        }).format(new Date(nextRunAt));
      } catch {
        formattedStart = new Date(nextRunAt).toISOString();
        displayTimezone = '';
      }
      return {
        visible: true,
        title: 'Scheduled task',
        description:
          'Next run: ' + formattedStart + (displayTimezone ? ' ' + displayTimezone : '') + '.',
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
  if (hasPreviousRun || hasStartedRun) {
    return {
      visible: true,
      title: 'Task waiting to continue',
      description: 'This task has already started. This task is queued to continue.',
      kind: 'continuing',
    };
  }
  return {
    visible: true,
    title: blockedForCapacity
      ? 'Waiting for employee availability'
      : blockedForResource
        ? 'Waiting for the device'
        : 'Waiting to start',
    description: 'The employee will start this task when ready.',
    kind: 'queued',
  };
};
