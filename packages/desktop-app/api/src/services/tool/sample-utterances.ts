import type { SampleUtteranceConfig } from '@aglit-ai/types';

export const normalizeSampleUtterance = (value: string): string => {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

// Re-export for convenience
export type { SampleUtteranceConfig };

/**
 * Normalize sample utterances to SampleUtteranceConfig[].
 * Accepts either string[] or SampleUtteranceConfig[] (or mixed) as input.
 */
export const normalizeSampleUtterances = (input: unknown): SampleUtteranceConfig[] => {
  if (!Array.isArray(input)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: SampleUtteranceConfig[] = [];

  input.forEach(entry => {
    let utterance: string | null = null;
    let fixedInputs: Record<string, unknown> | undefined;

    if (typeof entry === 'string') {
      utterance = entry.trim();
    } else if (entry && typeof entry === 'object') {
      const rawUtterance = (entry as { utterance?: unknown }).utterance;
      if (typeof rawUtterance === 'string') {
        utterance = rawUtterance.trim();
      }
      const rawFixedInputs = (entry as { fixedInputs?: unknown }).fixedInputs;
      if (rawFixedInputs && typeof rawFixedInputs === 'object' && !Array.isArray(rawFixedInputs)) {
        fixedInputs = rawFixedInputs as Record<string, unknown>;
      }
    }

    if (!utterance) {
      return;
    }

    const key = normalizeSampleUtterance(utterance);
    if (!key || seen.has(key)) {
      return;
    }
    seen.add(key);

    const config: SampleUtteranceConfig = { utterance };
    if (fixedInputs) config.fixedInputs = { ...fixedInputs };
    normalized.push(config);
  });

  return normalized;
};
