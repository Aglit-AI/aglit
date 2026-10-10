import type { CallToolResult } from '@aglit-ai/types';

const REMINDER_PROBABILITY = 0.2;

export const TODO_PROGRESS_HINT =
  'Todo reminder: Mark completed todos done as you go with a concise completionSummary and matching evidence; leave unfinished or unverified work open.';

export const PROOF_QUALITY_HINT =
  'Proof reminder: Match evidence to this todo’s claimed outcome. UI: show the actual changed component and title; retain action/result together when needed. PR: actual title, number, current state and live URL. Checks: actual command, checked target, output and exit status. Reading: inspected original file plus relevant passage/lines; no screenshot required. For images, inspect the exact attachment at about 390px wide; keep result and identifying text readable. Preserve originals and add a short honest caption. Use proof.filePath, proof.assetUri or an earlier successful source proof.toolExecutionId. A written completion receipt does not prove a fix.';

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
