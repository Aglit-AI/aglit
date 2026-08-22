const DOCUMENTATION_PROGRESS_HINT_PROBABILITY = 0.2;
export const TODO_STATE_CHECK_INTERVAL = 4;

export const TODO_STATE_CHECK_REQUIRED_HINT =
  '[TODO STATE CHECK REQUIRED] Several non-todo tools completed while unresolved todos remain. Call p1_todo view now and mark every genuinely completed item done with completionSummary plus its exact imageAssetUri before continuing; leave unfinished items pending.';

export const shouldRequireTodoStateCheck = (
  nonTodoCompletionCount: number,
  summary: { unresolvedItems?: Array<{ status?: string }> } | null | undefined
): boolean =>
  nonTodoCompletionCount >= TODO_STATE_CHECK_INTERVAL &&
  Array.isArray(summary?.unresolvedItems) &&
  summary.unresolvedItems.length > 0;

export const TODO_PROGRESS_HINT =
  'Progress checkpoint: Check the current todos after this tool result. Mark each genuinely completed todo done immediately with completionSummary plus the best matching proof. Never defer todo updates until the final response; leave unfinished or unverified todos unresolved.';

export const REAL_E2E_COMPLETION_GATE_HINT =
  'Real E2E completion gate: For code, tool, UI, mobile, stream, runtime, or deployment work, do not mark the task complete until the changed behavior passes through the actual product surface and real backend/runtime path with concrete evidence. Builds, type checks, unit tests, mocked flows, fixture pages, and process exit are supporting checks only. If real E2E is unavailable or fails, keep the task and validation todos open, state the precise blocker and failing gate, and continue recovery when possible.';

export const DOCUMENTATION_PROGRESS_HINT =
  'Documentation reminder: When this work introduces or changes a feature, API, workflow, architecture, security boundary, or deployment behavior, update the relevant durable documentation as the implementation evolves. Add or revise architecture, sequence, or flow diagrams when they materially clarify the interaction.';

export const PROOF_QUALITY_HINT =
  'Proof reminder: Match proof to the todo outcome. BEFORE mark_done, open the exact proof asset with the available image viewer and inspect its pixels yourself; do not trust only its filename, caption, metadata, or a successful capture response. For UI, mobile, browser, stream, document, image, or other visible work, primary proof MUST be a fresh screenshot, live frame, rendered preview, or product artifact captured after completion that clearly shows the actual finished result, not the work in progress or merely a completed status badge. The backend rejects terminal screenshots and test output for visible product-outcome todos such as fullscreen/UI fixes. Judge proof as a notification and Tasks-page thumbnail: the relevant result must be prominent, unobscured, and readable when reduced. Do not use a black, blank, stale, ambiguous, or unrelated frame. Also reject poorly framed or zoomed-out images, including excessive empty/black space, unrelated windows or chrome, and tiny nested screens. Recapture a clearer finished-state image when needed; do not use a random terminal snapshot as primary proof. Terminal snapshots are primary proof only when terminal output itself is the outcome, and otherwise are supporting evidence. Completion calls require the exact agent/session-scoped proof.imageAssetUri; when only part of the image proves the result, crop to that result with proof.boundingBox using normalized x, y, width, and height values (each from 0 to 1).';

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
