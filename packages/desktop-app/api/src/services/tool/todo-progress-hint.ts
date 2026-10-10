import type { CallToolResult } from '@aglit-ai/types';

const REMINDER_PROBABILITY = 0.2;

export const TODO_PROGRESS_HINT =
  'Todo reminder: When verified work finishes, explicitly call p1_todo with action="mark_done", completionSummary and matching inspected proof. Before your final reply, mark every verified finished todo done. Leave blocked or unverified work open.';

export const PROOF_QUALITY_HINT =
  'Proof reminder: For UI or visible bug fixes, exercise the original failing case in the tested app and capture the actual changed component and resulting state. Inspect the exact screenshot or short recording at about 390px wide; fix poor design or framing and recapture. Source files, diffs and PR receipts do not prove a UI fix. Caption the tested environment, action and observed result. Nonvisual bugs need actual reproducer/regression output. Files remain appropriate for reading/review. Attach that inspected evidence, then explicitly mark the todo done.';

export const isTodoCompletionCheckpoint = (toolId: string, action?: string): boolean =>
  (toolId === 'p1_todo' && ['add', 'view', 'mark_done'].includes(action ?? '')) ||
  (toolId === 'p1_system' && action === 'respond_to_user');

/** Occasional reminders during work; completion checkpoints request both explicitly. */
export const appendTodoProgressHint = (
  existingHint: unknown,
  todoRandomValue = Math.random(),
  proofRandomValue = Math.random()
): string | undefined => {
  const existing = typeof existingHint === 'string' ? existingHint.trim() : '';
  const hints = [existing];
  if (todoRandomValue < REMINDER_PROBABILITY && !existing.includes(TODO_PROGRESS_HINT)) {
    hints.push(TODO_PROGRESS_HINT);
  }
  if (proofRandomValue < REMINDER_PROBABILITY && !existing.includes(PROOF_QUALITY_HINT)) {
    hints.push(PROOF_QUALITY_HINT);
  }
  return hints.filter(Boolean).join('\n\n') || undefined;
};

export const attachTodoProgressHints = (
  result: CallToolResult,
  options: { toolId: string; action?: string; hasUnresolvedTodos: boolean },
  todoRandomValue = Math.random(),
  proofRandomValue = Math.random()
): CallToolResult => {
  const checkpoint = isTodoCompletionCheckpoint(options.toolId, options.action);
  if (!checkpoint && !options.hasUnresolvedTodos) return result;
  const hint = appendTodoProgressHint(
    result._meta?.x_aglit_ai_hint,
    checkpoint ? 0 : todoRandomValue,
    checkpoint ? 0 : proofRandomValue
  );
  return hint ? { ...result, _meta: { ...result._meta, x_aglit_ai_hint: hint } } : result;
};
