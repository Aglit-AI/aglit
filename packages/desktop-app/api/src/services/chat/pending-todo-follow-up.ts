import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import {
  appendSessionTimelineEntry,
  readLatestSessionUserSequence,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import type { PendingUserMessageService } from './pending-user-message-service';
import type { FollowUpDispatcher } from './follow-up-dispatcher';

export const PENDING_TODO_FOLLOW_UP =
  'Hint: You must resolve your open todos before ending the turn. ' +
  'Do all actionable work and verify results before marking todos done. Cancel only todos that were abandoned or are truly impossible. ' +
  'If a blocker remains, exhaust the available authorized recovery options. If only the user can unblock you, ' +
  'you must call Require user input with the exact answer or action needed and keep the blocked todos open. ' +
  'Do not end with only a description of the blocker. If the blocker can clear without the user, ' +
  'use the supported wait or recovery path instead of asking for input.';
export const TODO_AUTOMATION_SOURCE = 'pending_todo_automation';
const MAX_REMINDERS_PER_INPUT = 3;
const CONTINUATION_FILE = 'pending-todo-continuation.json';

type TodoContinuation = {
  hintSequence: number;
  reminderCount: number;
  unresolvedIds: string[];
};

function readContinuation(sessionPath: string): TodoContinuation | null {
  const file = path.join(sessionPath, CONTINUATION_FILE);
  if (!fs.existsSync(file)) return null;
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as TodoContinuation;
  if (!Number.isSafeInteger(value.hintSequence) || value.hintSequence < 1 ||
      !Number.isSafeInteger(value.reminderCount) || value.reminderCount < 1 ||
      value.reminderCount > MAX_REMINDERS_PER_INPUT || !Array.isArray(value.unresolvedIds) ||
      !value.unresolvedIds.every(id => typeof id === 'string' && id.length > 0))
    throw new Error('Cannot inspect pending todo continuation');
  return value;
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

/** Read eligibility without publishing input before the current MCP reply finishes. */
export function readPendingTodoFollowUpState(sessionPath: string): {
  unresolvedIds: string[];
  latestInputSequence: number;
  reminderCount: number;
} | null {
  const todoPath = path.join(sessionPath, 'todo-list.json');
  if (!fs.existsSync(todoPath)) return null;
  const list = JSON.parse(fs.readFileSync(todoPath, 'utf8'));
  if (!Array.isArray(list.items)) throw new Error('Cannot inspect pending todos');
  const unresolvedIds: string[] = list.items
    .filter(
      (item: any) =>
        item?.type === 'todo' && ['pending', 'in_progress', 'processing'].includes(item.status)
    )
    .map((item: any) => {
      if (typeof item.id !== 'string' || !item.id) throw new Error('Todo identity unavailable');
      return item.id;
    })
    .sort();
  if (!unresolvedIds.length) return null;

  const latestInputSequence = readLatestSessionUserSequence(sessionPath);
  if (latestInputSequence === null) return null;

  // Hints remain ordinary input, but cannot earn another turn by advancing the
  // user sequence themselves. Persist only the last reminder, never scan history.
  const previous = readContinuation(sessionPath);
  const continuing = previous?.hintSequence === latestInputSequence;
  const reminderCount = continuing ? previous.reminderCount : 0;
  if (continuing && (reminderCount >= MAX_REMINDERS_PER_INPUT ||
      unresolvedIds.length >= previous.unresolvedIds.length ||
      !unresolvedIds.every(id => previous.unresolvedIds.includes(id)))) return null;

  return { unresolvedIds, latestInputSequence, reminderCount };
}

/** Called only by the current native turn owner after a successful ordinary turn. */
export async function queuePendingTodoFollowUp(options: {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  mailbox: Pick<PendingUserMessageService, 'queue' | 'hasPending'>;
  dispatcher: Pick<FollowUpDispatcher, 'prepare' | 'ready' | 'dispatch' | 'forget'>;
  canContinue: () => Promise<boolean>;
  emit: (event: Record<string, unknown>) => void;
}): Promise<boolean> {
  const { employeeId, sessionId, sessionPath, mailbox } = options;
  // Real input owns the next turn; automation must not overtake it.
  if (mailbox.hasPending(sessionId)) return false;
  const state = readPendingTodoFollowUpState(sessionPath);
  if (!state) return false;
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
  if (!(await options.canContinue()) || mailbox.hasPending(sessionId) ||
      JSON.stringify(readPendingTodoFollowUpState(sessionPath)) !== JSON.stringify(state)) {
    await options.dispatcher.forget(dispatchRecord);
    return false;
  }
  const metadata = {
    source: TODO_AUTOMATION_SOURCE,
    clientMessageId: messageId,
    unresolvedTodoIds: unresolvedIds,
  };
  // Publish only after rechecking current ownership and user-input/stop state.
  mailbox.queue(
    sessionId,
    PENDING_TODO_FOLLOW_UP,
    {
      source: TODO_AUTOMATION_SOURCE,
      displayMessage: PENDING_TODO_FOLLOW_UP,
      idempotencyKey: messageId,
    }
  );
  const timestamp = new Date().toISOString();
  const hint = appendSessionTimelineEntry(sessionPath, {
    role: 'user',
    content: PENDING_TODO_FOLLOW_UP,
    timestamp,
    metadata,
  });
  saveContinuation(sessionPath, {
    hintSequence: hint.sequence,
    reminderCount: state.reminderCount + 1,
    unresolvedIds,
  });
  options.emit({
    type: 'message_added',
    message: {
      role: 'user',
      content: PENDING_TODO_FOLLOW_UP,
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
