const DOCUMENTATION_PROGRESS_HINT_PROBABILITY = 0.2;
export const TODO_PROGRESS_HINT =
  'Progress checkpoint: Check the current todos after this tool result. Mark each genuinely completed todo done immediately with completionSummary plus the best matching proof. Never defer todo updates until the final response; leave unfinished or unverified todos unresolved.';

export const REAL_E2E_COMPLETION_GATE_HINT =
  'Real E2E completion gate: For code, tool, UI, mobile, stream, runtime, or deployment work, do not mark the task complete until the changed behavior passes through the actual product surface and real backend/runtime path with concrete evidence. Builds, type checks, unit tests, mocked flows, fixture pages, and process exit are supporting checks only. If real E2E is unavailable or fails, keep the task and validation todos open, state the precise blocker and failing gate, and continue recovery when possible.';

export const DOCUMENTATION_PROGRESS_HINT =
  'Documentation reminder: When this work introduces or changes a feature, API, workflow, architecture, security boundary, or deployment behavior, update the relevant durable documentation as the implementation evolves. Add or revise architecture, sequence, or flow diagrams when they materially clarify the interaction.';

export const PROOF_QUALITY_HINT =
  'Proof: For a UI or other visible outcome, capture and inspect a fresh screenshot/video of the actual finished result. Attach it when marking the matching todo done using proof.filePath with the exact absolute path of the file you inspected; the backend saves a stable copy and notification preview without starting another review agent. An existing scoped proof.assetUri is also accepted; do not invent asset URLs. Show the actual image in the user-facing completion reply too. A filename, test output, terminal screenshot, completed badge, or blank/stale frame does not prove a UI result. Keep visual verification pending if capture or attachment fails and report the exact error. Current-state or before screenshots belong in progress updates and must be labeled accordingly. For terminal/test milestones, attach the inspected terminal output capture or output file; for file/code milestones, attach the actual inspected file; for rendered browser/UI milestones, attach the inspected browser image. Use proof.filePath for that existing artifact rather than completing with only a summary. Every completed todo needs concrete attached evidence. For nonvisual work or coordination, proof.toolExecutionId can reference the successful source action and its real result is rendered with the shared tool preview. Never use the p1_todo mark_done execution, task completion/status execution, or a self-authored completion receipt as proof. Do not manufacture screenshots or replace real evidence with a written receipt. Fix the actual evidence gap after rejection rather than relabeling the same asset. Keep the relevant result readable in the notification thumbnail; optional proof.boundingBox uses normalized x, y, width and height.';

export const shouldAttachCompletionHints = (options: {
  toolId: string;
  action?: string;
  hasUnresolvedTodos?: boolean;
}): boolean => {
  const action = typeof options.action === 'string' ? options.action.trim() : '';
  if (options.toolId === 'p1_todo' && action === 'mark_done') {
    return true;
  }
  if (options.toolId === 'p1_todo' && action === 'view' && options.hasUnresolvedTodos === true) {
    return true;
  }
  if (options.toolId === 'p1_system' && action === 'respond_to_user') {
    return true;
  }
  return false;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const UNRESOLVED_TODO_STATUSES = new Set(['pending', 'in_progress', 'processing']);

export const toolResultHasUnresolvedTodos = (result: {
  _meta?: Record<string, unknown>;
}): boolean => {
  const typed = isRecord(result._meta) ? result._meta.result : undefined;
  if (!isRecord(typed)) {
    return false;
  }
  const summary = isRecord(typed.summary) ? typed.summary : undefined;
  if (summary?.allResolved === false) {
    return true;
  }
  if (Array.isArray(summary?.unresolvedItems) && summary.unresolvedItems.length > 0) {
    return true;
  }
  if (
    Array.isArray(typed.items) &&
    typed.items.some(
      item => isRecord(item) && UNRESOLVED_TODO_STATUSES.has(String(item.status ?? ''))
    )
  ) {
    return true;
  }
  return false;
};

export const appendTodoProgressHint = (
  existingHint: unknown,
  todoRandomValue = Math.random(),
  documentationRandomValue = Math.random(),
  _proofRandomValue = Math.random()
): string | undefined => {
  const normalizedExistingHint =
    typeof existingHint === 'string' && existingHint.trim().length > 0
      ? existingHint.trim()
      : undefined;

  const hints = [normalizedExistingHint];
  // Progress is a deterministic checkpoint after every tool result. Random reminders were
  // routinely ignored and allowed completed work to remain pending until the final response.
  void todoRandomValue;
  hints.push(TODO_PROGRESS_HINT);
  // Real product validation is also a completion invariant. Keep this adjacent to the todo
  // checkpoint so an unavailable E2E path cannot be mistaken for successful completion.
  hints.push(REAL_E2E_COMPLETION_GATE_HINT);
  if (documentationRandomValue < DOCUMENTATION_PROGRESS_HINT_PROBABILITY) {
    hints.push(DOCUMENTATION_PROGRESS_HINT);
  }
  // Proof selection is a completion invariant, not an occasional reminder.
  hints.push(PROOF_QUALITY_HINT);
  return hints.filter((hint): hint is string => Boolean(hint)).join('\n\n') || undefined;
};
