import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import {
  appendSessionTimelineEntry,
  readRecentSessionTimelineEntries,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { withMessageSenderContext } from './message-sender-context';
import type { PendingUserMessageService } from './pending-user-message-service';
import type { FollowUpDispatcher } from './follow-up-dispatcher';

export const PENDING_TODO_FOLLOW_UP =
  'Hint: Finish your todos. Do the next actionable step and verify the result before marking it done. Cancel todos that were abandoned or are impossible. Use Require user input when you need a specific answer or action from the user. Leave temporarily blocked todos open and explain what is blocking them.';
export const TODO_AUTOMATION_SOURCE = 'pending_todo_automation';
export const TODO_AUTOMATION_AUTHOR = {
  kind: 'agent' as const,
  id: 'task-automation',
  displayName: 'Hint',
  role: 'automation',
};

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

  // Every hint is an ordinary attributed input. Anchor its identity to the latest
  // input, without a separate progress counter or automation-only history window.
  const latestInput = readRecentSessionTimelineEntries(sessionPath, {
    limit: 1,
    roles: ['user'],
    newestFirst: true,
  })[0];
  if (!latestInput) return null;

  return {
    unresolvedIds,
    latestInputSequence: latestInput.sequence,
  };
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
    author: TODO_AUTOMATION_AUTHOR,
    clientMessageId: messageId,
    unresolvedTodoIds: unresolvedIds,
  };
  // Publish only after rechecking current ownership and user-input/stop state.
  mailbox.queue(
    sessionId,
    withMessageSenderContext(PENDING_TODO_FOLLOW_UP, TODO_AUTOMATION_AUTHOR, null),
    {
      source: TODO_AUTOMATION_SOURCE,
      displayMessage: PENDING_TODO_FOLLOW_UP,
      idempotencyKey: messageId,
    }
  );
  const timestamp = new Date().toISOString();
  appendSessionTimelineEntry(sessionPath, {
    role: 'user',
    content: PENDING_TODO_FOLLOW_UP,
    timestamp,
    metadata,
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
