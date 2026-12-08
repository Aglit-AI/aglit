/**
 * Picks the durable run a chat's `p1_system wait until` attaches to.
 *
 * A task chat keeps one durable run, but that run is not always `running` when the agent
 * asks for a wake-up. After an earlier durable wait the run stays `paused` while the user's
 * follow-ups execute as ordinary chat turns, and a finished task turn leaves it `succeeded`.
 * Refusing in those states left task chats with no way to schedule their own wake-up
 * (EFTO-406). This module holds only the pure selection so it can be exercised directly.
 */

export type DurableWaitRunState =
  | 'waiting'
  | 'starting'
  | 'running'
  | 'paused'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type DurableWaitRunCandidate = {
  id: string;
  taskId: string;
  sessionId: string | null;
  state: DurableWaitRunState;
  updatedAt: number;
};

/**
 * - `attached`: the run is live (starting/running); pause it in place.
 * - `queued`: the run is waiting without an owner; pause it in place.
 * - `parked`: the run is paused, succeeded, failed or cancelled; reopen it with a future
 *   availability so no scheduler can claim it, then pause it on the new condition.
 * - `none`: no run of an open task belongs to this chat.
 */
export type DurableWaitRunSelection<T extends DurableWaitRunCandidate> =
  | { kind: 'attached' | 'queued' | 'parked'; run: T }
  | { kind: 'none' };

const LIVE_STATES: ReadonlySet<DurableWaitRunState> = new Set(['starting', 'running']);
const PARKED_STATES: ReadonlySet<DurableWaitRunState> = new Set([
  'paused',
  'succeeded',
  'failed',
  'cancelled',
]);

export function selectDurableWaitRun<T extends DurableWaitRunCandidate>(
  runs: readonly T[],
  sessionId: string,
  isOpenTask: (taskId: string) => boolean
): DurableWaitRunSelection<T> {
  const own = runs
    .filter(run => run.sessionId === sessionId && isOpenTask(run.taskId))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const live = own.find(run => LIVE_STATES.has(run.state));
  if (live) return { kind: 'attached', run: live };
  const queued = own.find(run => run.state === 'waiting');
  if (queued) return { kind: 'queued', run: queued };
  const parked = own.find(run => PARKED_STATES.has(run.state));
  if (parked) return { kind: 'parked', run: parked };
  return { kind: 'none' };
}

/** Shown when a chat has no task run at all. Says what to do instead of refusing silently. */
export const NO_TASK_RUN_FOR_DURABLE_WAIT_MESSAGE =
  'This chat has no task run, so no wake-up was scheduled. To make it durable, call ' +
  'p1_system action="set_chat_title" with createTask=true, then call p1_system wait with until again. ' +
  'For a wait under 5 minutes, call p1_system wait with seconds (up to 300) instead.';

/**
 * True when a task is paused only because its run is waiting on a registered durable wake-up.
 * A follow-up (teammate message, user message, todo reminder) delivered then must run as an
 * ordinary chat turn and leave the wake-up in place: resuming the row would clear it, which is
 * how a teammate message silently cancelled an agent's wake-up (EFTO-406, EFTO-379 22:31 UTC).
 */
export function isDurableWaitPause(
  task: { status?: string | null } | null | undefined,
  run: { state?: string | null; waitCondition?: unknown } | null | undefined
): boolean {
  // A stop or reassignment pause stores an empty `{}` condition. That is not a wake-up: treating
  // it as one routed an operator's continue into a side turn that a stopped session cannot start,
  // so the reply failed instead of resuming the task.
  const condition = run?.waitCondition as { type?: unknown } | null | undefined;
  return task?.status === 'paused' && run?.state === 'paused' &&
    typeof condition?.type === 'string' && condition.type.length > 0;
}

/**
 * Same question answered from the task alone. A run created for a wake-up by
 * attachDurableWaitRun is not recorded as the chat's session-config taskRunId, so the follow-up
 * dispatcher cannot always find the paused run; pauseTaskUntil still records the wait on the
 * task with the chat's session id (EFTO-406 Dev repro, AGLI-85: "No provider turn could be
 * started for the chat").
 */
export function isDurableWaitTaskPause(
  task: { status?: string | null; waitingCondition?: unknown } | null | undefined,
  sessionId: string
): boolean {
  const condition = task?.waitingCondition as { type?: unknown; session_id?: unknown } | null | undefined;
  return task?.status === 'paused' && condition?.type === 'wait_until' && condition.session_id === sessionId;
}
