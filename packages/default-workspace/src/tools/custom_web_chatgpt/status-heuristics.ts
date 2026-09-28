export const FINAL_ASSISTANT_RESPONSE_SETTLE_MS = 5_000;

export const assistantTextLooksInProgress = (text?: string): boolean => {
  if (!text || typeof text !== 'string') return false;
  const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!normalized) return false;
  const looksInProgress =
    /\b(creating|analyzing|processing|rendering|generating)\s+images?\b/i.test(normalized) ||
    /\bimage\s+(is\s+)?(being\s+)?(created|generated)\b/i.test(normalized) ||
    /\bworking on\b/i.test(normalized);
  const looksComplete = /\bimage\s+(created|generated|ready)\b/i.test(normalized);
  return looksInProgress && !looksComplete;
};

export const shouldAbortForInProgressState = (params: {
  assistantText?: string;
  assistantPending?: boolean;
  generationActive?: boolean;
}): boolean => {
  const textLooksInProgress = assistantTextLooksInProgress(params.assistantText);
  const stillGenerating = Boolean(params.assistantPending) || Boolean(params.generationActive);
  return textLooksInProgress && stillGenerating;
};

export const resolveAssistantRuntimeState = (params: {
  assistantText?: string;
  assistantPending?: boolean;
  generationActive?: boolean;
}): {
  assistantPending: boolean;
  generationActive: boolean;
  hasExplicitRuntimeSignal: boolean;
} => {
  const textLooksInProgress = assistantTextLooksInProgress(params.assistantText);
  const hasExplicitAssistantPending = typeof params.assistantPending === 'boolean';
  const hasExplicitGenerationActive = typeof params.generationActive === 'boolean';
  const hasExplicitRuntimeSignal = hasExplicitAssistantPending || hasExplicitGenerationActive;
  const assistantPending = hasExplicitAssistantPending
    ? (params.assistantPending ?? false)
    : textLooksInProgress || !hasExplicitRuntimeSignal;
  const generationActive = hasExplicitGenerationActive
    ? (params.generationActive ?? false)
    : textLooksInProgress || !hasExplicitRuntimeSignal;

  return {
    assistantPending,
    generationActive,
    hasExplicitRuntimeSignal,
  };
};

export const shouldTreatAssistantResponseAsFinal = (params: {
  assistantText?: string;
  assistantPending?: boolean;
  generationActive?: boolean;
}): boolean => {
  const normalized = typeof params.assistantText === 'string' ? params.assistantText.trim() : '';
  if (!normalized) return false;
  if (assistantTextLooksInProgress(normalized)) return false;
  return !params.assistantPending && !params.generationActive;
};

export const hasAssistantResponseSettled = (
  stableForMs: number,
  minimumSettledMs = FINAL_ASSISTANT_RESPONSE_SETTLE_MS
): boolean => stableForMs >= minimumSettledMs;
