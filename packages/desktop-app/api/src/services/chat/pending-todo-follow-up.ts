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
  'Continue the original task: inspect the pending todos, choose one currently executable todo, perform its next concrete operation, verify the outcome, and mark it done with matching inspected proof. A status reply or queued message is not completion. If all remaining todos are blocked, report the exact blocker and leave them open. Cancel only abandoned work. Preserve user pauses, approvals and release holds.';
export const TODO_AUTOMATION_SOURCE = 'pending_todo_automation';
export const TODO_AUTOMATION_AUTHOR = {
  kind: 'agent' as const,
  id: 'task-automation',
  displayName: 'Task Automation',
  role: 'automation',
};
const MAX_FOLLOW_UPS_PER_INPUT = 3;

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
  if (previous.length >= MAX_FOLLOW_UPS_PER_INPUT) return null;
  const lastIds = (previous.at(-1)?.metadata as Record<string, unknown> | undefined)
    ?.unresolvedTodoIds;
  // Acknowledgements, status toggles, and replacing todos are not progress. Require a
  // resolved original todo before another reminder, with a hard ceiling per new input.
  if (
    previous.length &&
    (!Array.isArray(lastIds) ||
      unresolvedIds.length >= lastIds.length ||
      !unresolvedIds.every(id => lastIds.includes(id)))
  ) {
    return null;
  }
  return { unresolvedIds, latestInputSequence: latestInput.sequence };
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
  const { unresolvedIds, latestInputSequence } = state;
  const messageId =
    'pending-todo:' +
    createHash('sha256')
      .update(JSON.stringify([employeeId, sessionId, latestInputSequence, unresolvedIds]))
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
