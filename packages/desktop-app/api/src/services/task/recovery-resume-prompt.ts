import fs from 'node:fs';
import path from 'node:path';
import { readRecentSessionTimelineEntries } from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';

/**
 * The durable-recovery resume prompt. A generic "reconcile, then continue" prompt
 * let agents spend the turn re-reading state and reply that nothing changed, so
 * the same prompt came back again. The prompt now names the next open todo, asks
 * for a tool-backed step on it, and escalates once a run has been resumed
 * repeatedly without finishing.
 */
export type RecoveryTodo = { content: string; status: string; order?: number };

const OPEN = new Set(['pending', 'in_progress']);
const MAX_STEP_CHARS = 200;

/** Read the session's todo list. Missing or malformed lists yield no todos. */
export function readRecoveryTodos(sessionPath: string): RecoveryTodo[] {
  try {
    const file = path.join(sessionPath, 'todo-list.json');
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return [];
    const items = (JSON.parse(fs.readFileSync(file, 'utf8')) as { items?: unknown })?.items;
    if (!Array.isArray(items)) return [];
    return items.flatMap(item => {
      const entry = item as Record<string, unknown>;
      return typeof entry?.content === 'string' && typeof entry.status === 'string'
        ? [{ content: entry.content, status: entry.status,
            ...(typeof entry.order === 'number' ? { order: entry.order } : {}) }]
        : [];
    });
  } catch {
    return [];
  }
}

/** A reply-only task can deliver the same answer on every automatic wake.
 * Require three adjacent machine prompts and identical final answers in this
 * run. A user turn, tool, new instruction or different reply breaks the loop.
 */
export function repeatedBackgroundReply(sessionPath: string, enqueuedAt: number): boolean {
  try {
    // Even an unreadable checklist may contain outstanding work.
    if (fs.statSync(path.join(sessionPath, 'todo-list.json'), { throwIfNoEntry: false })) return false;
    const tail = readRecentSessionTimelineEntries(sessionPath, { limit: 6 });
    if (tail.length !== 6 || !(Date.parse(tail[0].timestamp) >= enqueuedAt)) return false;
    const [prompt, answer] = tail;
    if (typeof prompt.content !== 'string' || !prompt.content.trim() ||
        typeof answer.content !== 'string' || !answer.content.trim()) return false;
    return tail.every((entry, index) => {
      if (entry.sequence !== prompt.sequence + index) return false;
      if (index % 2 === 1) return entry.role === 'assistant' &&
        entry.metadata?.fromProviderFinalAnswer === true && entry.content === answer.content;
      return entry.role === 'user' && !!entry.metadata && 'sourceDetail' in entry.metadata &&
        entry.metadata.sourceDetail === 'background_task_execution' &&
        entry.content === prompt.content && !entry.metadata?.attachments?.length;
    });
  } catch {
    // Unavailable history cannot establish a repeated reply.
    return false;
  }
}

const oneLine = (value: string) => {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > MAX_STEP_CHARS ? text.slice(0, MAX_STEP_CHARS - 1) + '…' : text;
};

export function buildRecoveryResumePrompt(input: {
  taskLabel: string;
  todos: RecoveryTodo[];
  /** Earlier recovery restarts of this same run within the tracking window. */
  previousResumes: number;
}): string {
  const open = input.todos
    .filter(todo => OPEN.has(todo.status))
    .sort((a, b) => (a.status === 'in_progress' ? 0 : 1) - (b.status === 'in_progress' ? 0 : 1) ||
      (a.order ?? 0) - (b.order ?? 0));
  const parts = [`Resume durable task ${JSON.stringify(input.taskLabel)} in this same task and session.`];
  if (open.length) {
    parts.push(`${open.length} of ${input.todos.length} todos are open. Next step: ${JSON.stringify(oneLine(open[0].content))}.`);
    parts.push('Do that step now with tools. Read only the state it needs: task status and teammate updates for it, and upstream Git before editing a shared checkout (never overwrite dirty edits or rebase shared history).');
  } else if (input.todos.length) {
    parts.push('Every todo is resolved. Check the task’s acceptance criteria against fresh evidence: complete the task if they are met, otherwise add the missing todo and do it now.');
  } else {
    parts.push('There is no todo list. Add short todos for the remaining acceptance criteria, then do the first one now with tools.');
  }
  parts.push('A reply without a tool call is not progress. If the step needs something only a person can provide, record the exact blocker on the task and schedule a durable wait (p1_system wait with until) instead of replying.');
  if (input.previousResumes >= 2) {
    parts.push(`This run has been resumed ${input.previousResumes + 1} times without finishing. Do not summarize or re-check what you already know: act on the step above, or record its blocker and wait.`);
  }
  parts.push('Do not create a replacement task or session.');
  return parts.join(' ');
}
