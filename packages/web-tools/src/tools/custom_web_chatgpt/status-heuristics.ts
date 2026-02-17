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
