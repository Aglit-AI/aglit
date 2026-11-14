import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import {
  appendSessionTimelineEntry,
  readRecentSessionTimelineEntries,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import { withMessageSenderContext } from './message-sender-context';
import type { PendingUserMessageService } from './pending-user-message-service';

export const PENDING_TODO_FOLLOW_UP =
  'Finish your todos. Do the next actionable step and verify the result before marking it done. Cancel todos that were abandoned or are impossible. Use Require user input when you need a specific answer or action from the user. Leave temporarily blocked todos open and explain what is blocking them.';
export const TODO_AUTOMATION_SOURCE = 'pending_todo_automation';
export const TODO_AUTOMATION_AUTHOR = {
  kind: 'agent' as const,
  id: 'task-automation',
  displayName: 'Task Automation',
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
  continuationSequence: number;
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

  // Reading user entries only keeps this bounded even in tool-heavy conversations.
  const entries = readRecentSessionTimelineEntries(sessionPath, {
    limit: 512,
    roles: ['user'],
    newestFirst: false,
  });
  const latestInput = [...entries]
    .reverse()
    .find(entry => entry.metadata?.source !== TODO_AUTOMATION_SOURCE);
  if (!latestInput) return null;
  const previous = entries.filter(
    entry =>
      entry.sequence > latestInput.sequence && entry.metadata?.source === TODO_AUTOMATION_SOURCE
  );
  if (previous.length >= 3) return null;
  const lastReminder = previous.at(-1);
  if (lastReminder) {
    const lastIds = lastReminder.metadata?.unresolvedTodoIds;
    if (
      !Array.isArray(lastIds) ||
      unresolvedIds.length >= lastIds.length ||
      !unresolvedIds.every(id => lastIds.includes(id))
    ) return null;
  }

  return {
    unresolvedIds,
    latestInputSequence: latestInput.sequence,
    continuationSequence: lastReminder?.sequence ?? latestInput.sequence,
  };
}

/** Called only by the current native turn owner after a successful ordinary turn. */
export function queuePendingTodoFollowUp(options: {
  employeeId: string;
  sessionId: string;
  sessionPath: string;
  mailbox: Pick<PendingUserMessageService, 'queue' | 'hasPending'>;
  emit: (event: Record<string, unknown>) => void;
}): boolean {
  const { employeeId, sessionId, sessionPath, mailbox } = options;
  // Real input owns the next turn; automation must not overtake it.
  if (mailbox.hasPending(sessionId)) return false;
  const state = readPendingTodoFollowUpState(sessionPath);
  if (!state) return false;
  const { unresolvedIds, latestInputSequence, continuationSequence } = state;
  const messageId =
    'pending-todo:' +
    createHash('sha256')
      .update(JSON.stringify([employeeId, sessionId, latestInputSequence, continuationSequence, unresolvedIds]))
      .digest('hex');
  const metadata = {
    source: TODO_AUTOMATION_SOURCE,
    author: TODO_AUTOMATION_AUTHOR,
    clientMessageId: messageId,
    unresolvedTodoIds: unresolvedIds,
  };
  // Queue before acknowledging persistence. Native delivery occurs only after this
  // synchronous check returns; the durable mailbox deduplicates the exact identity.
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
  return true;
}
