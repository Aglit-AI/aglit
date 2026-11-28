const readLabel = (value: unknown) => typeof value === 'string' ? value.trim() : '';

export function timelineModelLabel(
  metadata?: Readonly<Record<string, unknown>> | null,
  { showReasoningPrefix = true }: { showReasoningPrefix?: boolean } = {},
) {
  const model = readLabel(metadata?.model) || readLabel(metadata?.chatModel);
  const effort = readLabel(metadata?.reasoningEffort) || readLabel(metadata?.reasoning_effort);
  const effortLabel = effort && showReasoningPrefix ? `Reasoning: ${effort}` : effort;
  return [model, effortLabel].filter(Boolean).join(' · ');
}
