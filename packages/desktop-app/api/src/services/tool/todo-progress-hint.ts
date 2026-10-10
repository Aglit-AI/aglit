import type { CallToolResult } from '@aglit-ai/types';

const REMINDER_PROBABILITY = 0.2;

export const TODO_PROGRESS_HINT =
  'Todo reminder: Mark completed todos done as you go with a concise completionSummary and matching evidence; leave unfinished or unverified work open.';

export const PROOF_QUALITY_HINT =
  'Proof reminder: Match evidence to the claimed outcome. Before completing UI work, inspect the actual design and exact phone-size image. Fix poor layout, spacing, legibility or clipping within task scope, recapture and inspect again. Show the changed component and identifying context. PR: actual title, number, state and live URL. Checks: actual command, target, output and exit status. Reading: inspected original file plus relevant passage; no screenshot required. Inspect image proof at about 390px wide; result text must be readable. Preserve originals and add a short honest caption. Use proof.filePath, proof.assetUri or an earlier successful source proof.toolExecutionId.';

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
