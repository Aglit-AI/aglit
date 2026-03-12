export type GrokImagineComposerSnapshot = {
  inputText: string;
  inputLength: number;
  generationActive: boolean;
  pendingUpload: boolean;
};

const normalizeForMatch = (text: string): string =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .trim();

export const grokImagineSubmissionLooksStarted = (
  prompt: string,
  baseline: GrokImagineComposerSnapshot,
  current: GrokImagineComposerSnapshot
): boolean => {
  if (current.generationActive) {
    return true;
  }

  if (baseline.inputLength > 0 && current.inputLength === 0) {
    return true;
  }

  const promptNeedle = normalizeForMatch(prompt).slice(0, 64);
  if (!promptNeedle) {
    return false;
  }

  const baselineText = normalizeForMatch(baseline.inputText || '');
  const currentText = normalizeForMatch(current.inputText || '');
  if (!currentText) {
    return baseline.inputLength > 0 && current.inputLength === 0;
  }
  if (currentText.includes(promptNeedle)) {
    return false;
  }
  if (
    !baselineText.includes(promptNeedle) &&
    current.inputLength < Math.max(10, baseline.inputLength / 2)
  ) {
    return true;
  }

  return false;
};
