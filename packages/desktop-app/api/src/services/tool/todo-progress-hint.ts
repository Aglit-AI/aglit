const TODO_PROGRESS_HINT_PROBABILITY = 0.2;

export const TODO_PROGRESS_HINT =
  'Progress reminder: Check the current todos now. Mark each todo that is genuinely complete as done immediately with the best available proof; leave unfinished or unverified todos unresolved. When this work introduces or changes a feature, API, workflow, architecture, or deployment behavior, update the relevant documentation as the implementation evolves, including architecture or sequence diagrams when they materially clarify the flow.';

export const appendTodoProgressHint = (
  existingHint: unknown,
  randomValue = Math.random()
): string | undefined => {
  const normalizedExistingHint =
    typeof existingHint === 'string' && existingHint.trim().length > 0
      ? existingHint.trim()
      : undefined;

  if (randomValue >= TODO_PROGRESS_HINT_PROBABILITY) {
    return normalizedExistingHint;
  }

  return normalizedExistingHint
    ? `${normalizedExistingHint}\n\n${TODO_PROGRESS_HINT}`
    : TODO_PROGRESS_HINT;
};
