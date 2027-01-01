import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import {
  appendSessionTimelineEntry,
  readLatestSessionUserSequence,
  readRecentSessionTimelineEntries,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { container } from 'tsyringe';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { PendingUserMessageService } from './pending-user-message-service';
import type { FollowUpDispatcher } from './follow-up-dispatcher';

const MAX_LISTED_TODOS = 8;
export const STALLED_TODO_REASON_PREFIX = 'Stopped after a reminder with ';

export type PendingTodo = { id: string; content: string; status: string };

const clip = (value: string, max: number) => {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/** One concrete, bounded instruction. It never asks to restart or replace preserved processes. */
export function buildPendingTodoFollowUp(input: {
  todos: PendingTodo[];
  blocker?: string | null;
  failure?: string | null;
  canScheduleWait?: boolean;
}): string {
  const listed = input.todos.slice(0, MAX_LISTED_TODOS)
    .map(todo => `- [${todo.status}] ${clip(todo.content || todo.id, 200)}`);
  if (input.todos.length > listed.length) listed.push(`- …and ${input.todos.length - listed.length} more`);
  const blocker = input.blocker?.trim();
  const summary = [
    input.failure
      ? `Hint: Your last turn failed (${clip(input.failure, 240)}) and these todos are still open:`
      : 'Hint: Your turn ended with these todos still open:',
    ...listed,
  ];
  if (blocker) {
    return [
      ...summary,
      `Recorded blocker — ${clip(blocker, 500)}`,
      'Continue independent work. Complete verified todos with evidence. Keep blocked work open.',
      'Retry only with new evidence or a concrete recovery step. Skip repeated checks and status recaps.',
      'For denied writes, privately preserve the draft and record the device, relative path, operation and exact error without secrets. Respect permissions.',
      ...(input.canScheduleWait
        ? ['Use p1_system wait with until only for a known recovery event. Avoid speculative timers.']
        : []),
      'If nothing can advance, state the resume condition once and stop. Ask only for an essential human action.',
    ].join('\n');
  }
  return [
    ...summary,
    'No blocker is recorded on this task.',
    'Continue with the first applicable step:',
    '1. Do the next concrete step on one of these todos now, then mark it done or update it with what changed. ' +
      'Unblock yourself first: resolve credentials and sign-ins through the managed-device credential lookup in the standing policies, ' +
      'and restore Dev or other runtimes through their supported launcher or reload, keeping the original profile and active work.',
    input.canScheduleWait
      ? '2. If only a temporary dependency remains, schedule a wake-up in this task, even if the previous run ended. ' +
        'Call p1_system action="wait" with until for a known release (release_landed with package and commit), ' +
        'a health check (url_ok), or a specific recheck time (time with an ISO timestamp). ' +
        'For a running task with a supported task or device dependency, p1_task action="pause_until" also works. ' +
        'After the tool confirms the wake-up, end the turn. Saving a blocker note alone does not schedule a wake-up. ' +
        'Respect existing holds, approvals and waits. If scheduling fails, record the reason and keep the work open.'
      : '2. If the blocker will clear shortly, call p1_system action="wait" with seconds (up to 300) and omit until. ' +
        'For a longer blocker, take the next available recovery step or continue independent work. If neither is possible, record the exact dependency and the condition that would let work resume.',
    '3. Only as a last resort, for a step that truly needs a human (a physical approval, a device only they hold), ' +
      'call request_user_input once with every such step batched into one concrete ask. ' +
      'Never ask the user for work you are allowed to do yourself.',
    'Before ending, report Done (actual checks and evidence), Left (remaining work and the observed blocker), and Needed from you (one human-only action, or None). Do not present planned or unverified work as done.',
    'If the work is already done or covered by another chat or commit, verify that and complete the todo with evidence. ' +
      'Routine operational choices are yours: use an idle team device without asking, accept a newer passing run as recovery evidence, and verify in Dev before Staging. ' +
      'Never weaken end-to-end encryption, pairing or revocation checks to get unblocked. ' +
      'Keep blocked todos open; cancel one only if it was abandoned or is impossible. Ending with only a description of the blocker counts as stuck, and so does ending with work left and nothing needed from you.',
  ].join('\n');
}

/** The task's waiting reason once a hint got no progress; it names what is open and how to resume. */
export function buildStalledTodoReason(todos: PendingTodo[], blocker?: string | null): string {
  const named = todos.slice(0, 2).map(todo => clip(todo.content || todo.id, 120)).join('; ');
  const more = todos.length > 2 ? ` and ${todos.length - 2} more` : '';
  return [
    `${STALLED_TODO_REASON_PREFIX}${todos.length} todo${todos.length === 1 ? '' : 's'} still open and no progress: ${named}${more}.`,
    blocker?.trim() ? `Blocker: ${clip(blocker, 300)}` : '',
  ].filter(Boolean).join(' ');
}

export const TODO_AUTOMATION_SOURCE = 'pending_todo_automation';
const MAX_REMINDERS_PER_INPUT = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const CONTINUATION_FILE = 'pending-todo-continuation.json';
const RECENT_PROGRESS_ENTRIES = 128;
const PROGRESS_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  p1_file: ['patch', 'update', 'write', 'session_write'],
  p1_todo: ['mark_done'],
  p1_task: ['record_task_progress'],
};

type TodoContinuation = {
  hintSequence: number;
  reminderCount: number;
  unresolvedIds: string[];
  todoStatuses?: Record<string, string>;
  sentAt?: number[];
  /** Set once the turn a hint started ended with no todo progress and the task was escalated. */
  escalatedAt?: number;
};

function readContinuation(sessionPath: string): TodoContinuation | null {
  const file = path.join(sessionPath, CONTINUATION_FILE);
  if (!fs.existsSync(file)) return null;
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as TodoContinuation;
  if (!Number.isSafeInteger(value.hintSequence) || value.hintSequence < 1 ||
      !Number.isSafeInteger(value.reminderCount) || value.reminderCount < 1 ||
      value.reminderCount > MAX_REMINDERS_PER_INPUT || !Array.isArray(value.unresolvedIds) ||
      !value.unresolvedIds.every(id => typeof id === 'string' && id.length > 0) ||
      (value.sentAt !== undefined && (!Array.isArray(value.sentAt) || !value.sentAt.every(Number.isFinite))) ||
      (value.escalatedAt !== undefined && !Number.isFinite(value.escalatedAt)))
    throw new Error('Cannot inspect pending todo continuation');
  return value;
}

function madeProgress(sessionPath: string, previous: TodoContinuation, todos: PendingTodo[]): boolean {
  const currentIds = new Set(todos.map(todo => todo.id));
  if (previous.unresolvedIds.some(id => !currentIds.has(id)) ||
      todos.some(todo => previous.todoStatuses?.[todo.id] === 'pending' &&
        (todo.status === 'in_progress' || todo.status === 'processing'))) return true;

  return readRecentSessionTimelineEntries(sessionPath, {
    limit: RECENT_PROGRESS_ENTRIES, newestFirst: true, roles: ['tool'],
  }).some(entry => {
    const metadata = entry.metadata as (typeof entry.metadata & { status?: string });
    if (entry.sequence <= previous.hintSequence ||
        (entry.isError ?? entry.is_error) !== false || metadata?.status !== 'completed') return false;
    const toolName = (entry.toolName ?? entry.tool_name ?? '').split('__').at(-1) ?? '';
    if (toolName === 'apply_patch') return true;
    const action = entry.arguments?.action;
    return typeof action === 'string' && PROGRESS_ACTIONS[toolName]?.includes(action) === true;
  });
}

function saveContinuation(sessionPath: string, value: TodoContinuation): void {
  const file = path.join(sessionPath, CONTINUATION_FILE);
  const temporary = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

export function readCurrentTodoEscalation(sessionPath: string): number | undefined {
  try {
    const continuation = readContinuation(sessionPath);
    if (continuation?.escalatedAt !== undefined &&
        continuation.hintSequence === readLatestSessionUserSequence(sessionPath)) {
      return continuation.escalatedAt;
    }
  } catch {
    return undefined;
  }
}

export function canQueuePendingTodoFollowUp(state: {
  userStopped: boolean;
  released: boolean;
  paused: boolean;
  awaitingInput: boolean;
  pendingApproval: boolean;
  pendingTool: boolean;
  subInvocation: boolean;
}): boolean {
  return !Object.values(state).some(Boolean);
}

function sameState(
  current: ReturnType<typeof readPendingTodoFollowUpState>,
  expected: NonNullable<ReturnType<typeof readPendingTodoFollowUpState>>
): boolean {
  return current !== null && current.latestInputSequence === expected.latestInputSequence &&
    current.reminderCount === expected.reminderCount &&
    JSON.stringify(current.unresolvedIds) === JSON.stringify(expected.unresolvedIds) &&
    JSON.stringify(current.sentAt) === JSON.stringify(expected.sentAt);
}

function readOpenTodos(sessionPath: string): PendingTodo[] | null {
  const todoPath = path.join(sessionPath, 'todo-list.json');
  if (!fs.existsSync(todoPath)) return null;
  const list = JSON.parse(fs.readFileSync(todoPath, 'utf8'));
  if (!Array.isArray(list.items)) throw new Error('Cannot inspect pending todos');
  const todos: PendingTodo[] = list.items
    .filter(
      (item: any) =>
        item?.type === 'todo' && ['pending', 'in_progress', 'processing'].includes(item.status)
    )
    .map((item: any) => {
      if (typeof item.id !== 'string' || !item.id) throw new Error('Todo identity unavailable');
      return { id: item.id, content: typeof item.content === 'string' ? item.content : '', status: item.status };
    });
  return todos;
}

/** Read eligibility without publishing input before the current MCP reply finishes. */
export function readPendingTodoFollowUpState(sessionPath: string, options: { afterFailedTurn?: boolean } = {}): {
  unresolvedIds: string[];
  todos: PendingTodo[];
  latestInputSequence: number;
  reminderCount: number;
  sentAt: number[];
} | null {
  const todos = readOpenTodos(sessionPath);
  if (!todos) return null;
  const unresolvedIds = todos.map(todo => todo.id).sort();
  if (!unresolvedIds.length) return null;

  const latestInputSequence = readLatestSessionUserSequence(sessionPath);
  if (latestInputSequence === null) return null;

  // Hints remain ordinary input, but cannot earn another turn by advancing the
  // user sequence themselves. Only inspect a bounded tail after the last reminder.
  const previous = readContinuation(sessionPath);
  const continuing = previous?.hintSequence === latestInputSequence;
  const reminderCount = continuing ? previous.reminderCount : 0;
  if (continuing && (previous.escalatedAt !== undefined || reminderCount >= MAX_REMINDERS_PER_INPUT ||
      !madeProgress(sessionPath, previous, todos))) return null;
  // Read the clock only for the persisted window; equal state must compare equal on recheck.
  const now = Date.now();
  const sentAt = (previous?.sentAt ?? []).filter(at => at <= now && at > now - DAY_MS);

  return { unresolvedIds, todos, latestInputSequence, reminderCount, sentAt };
}

/** The open todos when the last input was a hint and its turn changed none of them. */
function readStalledAfterHint(sessionPath: string): PendingTodo[] | null {
  const previous = readContinuation(sessionPath);
  if (!previous || previous.escalatedAt !== undefined) return null;
  if (previous.hintSequence !== readLatestSessionUserSequence(sessionPath)) return null;
  const todos = readOpenTodos(sessionPath);
  if (!todos?.length) return null;
  return madeProgress(sessionPath, previous, todos) ? null : todos;
}

async function escalateStalledTodos(options: Parameters<typeof queuePendingTodoFollowUp>[0]): Promise<void> {
  const { sessionPath, sessionId, mailbox } = options;
  const previous = readContinuation(sessionPath), todos = readStalledAfterHint(sessionPath);
  if (!previous || !todos || mailbox.hasPending(sessionId) || !(await options.canContinue())) return;
  const continuation = JSON.stringify(previous), openTodos = JSON.stringify(todos);
  const context = await options.readTaskContext().catch(() => null);
  if (!context?.canScheduleWait) return;
  await options.escalate!({ todos, reason: buildStalledTodoReason(todos, context.blocker),
    // The caller resolves the owning task before claiming, so its async reads
    // cannot let an obsolete hint pause a task after new input or todo progress.
    claimEscalation: async () => {
      if (mailbox.hasPending(sessionId) || !(await options.canContinue())) return false;
      // Nothing asynchronous may separate these fresh reads from the marker.
      if (mailbox.hasPending(sessionId) ||
          JSON.stringify(readContinuation(sessionPath)) !== continuation ||
          readLatestSessionUserSequence(sessionPath) !== previous.hintSequence ||
          JSON.stringify(readStalledAfterHint(sessionPath)) !== openTodos) return false;
      // Record first: a failed escalation is never repeated for the same hint.
      saveContinuation(sessionPath, { ...previous, escalatedAt: Date.now() });
      return true;
    } })
    .catch(error => console.warn('[PendingTodoFollowUp] Escalation failed', error));
}

/**
 * Called by the current native turn owner after a successful ordinary turn, or by the
 * failed-turn recovery path (with `failure`) once the failed owner has been released.
 */
export async function queuePendingTodoFollowUp(options: {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  mailbox: Pick<PendingUserMessageService, 'queue' | 'hasPending'>;
  dispatcher: Pick<FollowUpDispatcher, 'prepare' | 'ready' | 'dispatch' | 'forget'>;
  canContinue: () => Promise<boolean>;
  emit: (event: Record<string, unknown>) => void;
  /** Null suppresses automation. A standalone chat may receive a hint but cannot park a task. */
  readTaskContext: () => Promise<{ canScheduleWait: boolean; blocker?: string | null } | null>;
  failure?: string;
  /**
   * Called at most once per hint when the turn it started ended with no todo progress.
   * Without this, the no-progress rule leaves the task silently idle.
   */
  escalate?: (input: { todos: PendingTodo[]; reason: string; claimEscalation: () => Promise<boolean> }) => Promise<void>;
}): Promise<boolean> {
  const { employeeId, sessionId, sessionPath, mailbox } = options;
  const stateOptions = { afterFailedTurn: Boolean(options.failure) };
  // Real input owns the next turn; automation must not overtake it.
  if (mailbox.hasPending(sessionId)) return false;
  const state = readPendingTodoFollowUpState(sessionPath, stateOptions);
  if (!state) {
    if (options.escalate) await escalateStalledTodos(options);
    return false;
  }
  const { unresolvedIds, latestInputSequence } = state;
  const messageId =
    'pending-todo:' +
    createHash('sha256')
      .update(JSON.stringify([employeeId, sessionId, latestInputSequence, unresolvedIds]))
      .digest('hex');
  // Use the same durable wake-up path as ordinary chat submissions. A visible
  // timeline row alone must never be mistaken for accepted, runnable input.
  const dispatchRecord = await options.dispatcher.prepare({
    employeeId, sessionId, sessionPath, messageId, userInitiated: false,
  });
  // A tool can register a wake-up during the turn. Check the task after preparing
  // dispatch so a parked task does not get an immediate automation turn instead.
  const context = await options.readTaskContext().catch(() => null);
  if (!context || !(await options.canContinue()) || mailbox.hasPending(sessionId) ||
      !sameState(readPendingTodoFollowUpState(sessionPath, stateOptions), state)) {
    await options.dispatcher.forget(dispatchRecord);
    return false;
  }
  const content = buildPendingTodoFollowUp({ todos: state.todos, failure: options.failure, ...context });
  const metadata = {
    source: TODO_AUTOMATION_SOURCE,
    clientMessageId: messageId,
    unresolvedTodoIds: unresolvedIds,
    ...(options.failure ? { afterFailedTurn: true } : {}),
  };
  // Publish only after rechecking current ownership and user-input/stop state.
  mailbox.queue(
    sessionId,
    content,
    {
      source: TODO_AUTOMATION_SOURCE,
      displayMessage: content,
      idempotencyKey: messageId,
    }
  );
  const timestamp = new Date().toISOString();
  const hint = appendSessionTimelineEntry(sessionPath, {
    role: 'user',
    content,
    timestamp,
    metadata,
  });
  saveContinuation(sessionPath, {
    hintSequence: hint.sequence,
    reminderCount: state.reminderCount + 1,
    unresolvedIds,
    todoStatuses: Object.fromEntries(state.todos.map(todo => [todo.id, todo.status])),
    sentAt: [...state.sentAt, Date.now()],
  });
  // An ordinary turn ended with todos still open: the model stopped before finishing.
  // Failed turns are system errors and are counted separately as failed turns.
  if (!options.failure) {
    void Promise.resolve()
      .then(() => container.resolve<FileStorageManager>('StorageManager').taskRuntime('session.lifecycle.usageEvent', {
        employeeId, sessionId, kind: 'stoppedOpenTodos', eventId: messageId,
      }))
      .catch(error => console.warn('[PendingTodoFollowUp] Stop counter not recorded', error));
  }
  options.emit({
    type: 'message_added',
    message: {
      role: 'user',
      content,
      timestamp,
      metadata,
    },
  });
  await options.dispatcher.ready(dispatchRecord);
  await options.dispatcher.dispatch(dispatchRecord).catch(error => {
    console.warn('[PendingTodoFollowUp] Hint remains durably queued', error);
    return false;
  });
  return true;
}
