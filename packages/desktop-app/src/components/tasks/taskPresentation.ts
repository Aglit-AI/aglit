const BACKGROUND_TASK_EXECUTION_PREFIX = /^BACKGROUND TASK EXECUTION:\s*/i;
const INTERNAL_TASK_INSTRUCTION_LINE =
  /^\s*(?:BACKGROUND TASK EXECUTION|PROOF RECOVERY|CLARIFICATION POLICY):[^\r\n]*(?:\r?\n|$)/gim;
const BACKGROUND_TASK_EXECUTION_PREAMBLE =
  /^This is a scheduled\/delegated task run, not a live voice turn\.\s*Do not call p1_system action=speak just to acknowledge the task\.\s*Start the requested work directly, keep todos current when useful, and finish with p1_system respond_to_user or request_clarification only if truly blocked\.\s*/i;

/** Removes scheduler-only instructions that must never become task-card copy. */
export const sanitizeTaskPresentationText = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const withoutInstructionLines = /[\r\n]/.test(value)
    ? value.replace(INTERNAL_TASK_INSTRUCTION_LINE, '').trim()
    : value.trim();
  if (!withoutInstructionLines) {
    return '';
  }
  const normalized = withoutInstructionLines.replace(/\s+/g, ' ').trim();
  if (!BACKGROUND_TASK_EXECUTION_PREFIX.test(normalized)) {
    return normalized;
  }
  const withoutPrefix = normalized.replace(BACKGROUND_TASK_EXECUTION_PREFIX, '');
  const withoutPreamble = withoutPrefix.replace(BACKGROUND_TASK_EXECUTION_PREAMBLE, '').trim();
  // Unknown/truncated scheduler preambles are internal metadata too. Prefer an
  // empty title (and the sanitized description fallback) over leaking fragments.
  return withoutPreamble === withoutPrefix ? '' : withoutPreamble;
};

export const pickDistinctTaskUpdate = (description: string, ...candidates: unknown[]): string => {
  const normalizedDescription = sanitizeTaskPresentationText(description).toLowerCase();
  for (const candidate of candidates) {
    const sanitized = sanitizeTaskPresentationText(candidate);
    if (sanitized && sanitized.toLowerCase() !== normalizedDescription) {
      return sanitized;
    }
  }
  return '';
};
