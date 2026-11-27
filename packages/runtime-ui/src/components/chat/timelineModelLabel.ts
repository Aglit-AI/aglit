const readLabel = (value: unknown) => typeof value === 'string' ? value.trim() : '';

export function timelineModelLabel(metadata?: Readonly<Record<string, unknown>> | null) {
  const model = readLabel(metadata?.model) || readLabel(metadata?.chatModel);
  const effort = readLabel(metadata?.reasoningEffort) || readLabel(metadata?.reasoning_effort);
  return [model, effort ? `Reasoning: ${effort}` : ''].filter(Boolean).join(' · ');
}
