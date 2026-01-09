import type { SampleUtteranceConfig } from '@aglit-ai/types';

const FILLER_TOKENS = new Set([
  'a',
  'an',
  'the',
  'hey',
  'hi',
  'hello',
  'yo',
  'please',
  'pls',
  'ok',
  'okay',
  'can',
  'could',
  'would',
  'will',
  'you',
  'me',
  'my',
  'us',
  'just',
  'now',
  'right',
  'quickly',
]);

export const normalizeSampleUtterance = (value: string): string => {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

export const tokenizeSampleUtterance = (value: string): string[] => {
  const normalized = normalizeSampleUtterance(value);
  return normalized ? normalized.split(' ') : [];
};

export const stripSampleUtteranceFillers = (value: string): string => {
  const tokens = tokenizeSampleUtterance(value);
  if (tokens.length === 0) {
    return '';
  }
  let start = 0;
  let end = tokens.length;

  while (start < end && FILLER_TOKENS.has(tokens[start])) {
    start += 1;
  }
  while (end > start && FILLER_TOKENS.has(tokens[end - 1])) {
    end -= 1;
  }

  return tokens.slice(start, end).join(' ');
};

const jaroDistance = (first: string, second: string): number => {
  if (first === second) {
    return 1;
  }

  const firstLen = first.length;
  const secondLen = second.length;
  if (firstLen === 0 || secondLen === 0) {
    return 0;
  }

  const matchWindow = Math.max(Math.floor(Math.max(firstLen, secondLen) / 2) - 1, 0);
  const firstMatches = new Array(firstLen).fill(false);
  const secondMatches = new Array(secondLen).fill(false);

  let matches = 0;
  for (let i = 0; i < firstLen; i += 1) {
    const start = Math.max(0, i - matchWindow);
    const end = Math.min(i + matchWindow + 1, secondLen);
    for (let j = start; j < end; j += 1) {
      if (secondMatches[j]) {
        continue;
      }
      if (first[i] !== second[j]) {
        continue;
      }
      firstMatches[i] = true;
      secondMatches[j] = true;
      matches += 1;
      break;
    }
  }

  if (matches === 0) {
    return 0;
  }

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < firstLen; i += 1) {
    if (!firstMatches[i]) {
      continue;
    }
    while (!secondMatches[k]) {
      k += 1;
    }
    if (first[i] !== second[k]) {
      transpositions += 1;
    }
    k += 1;
  }

  const transpositionCount = transpositions / 2;
  return (
    (matches / firstLen + matches / secondLen + (matches - transpositionCount) / matches) / 3
  );
};

export const scoreSampleUtteranceSimilarity = (first: string, second: string): number => {
  const normalizedFirst = normalizeSampleUtterance(first);
  const normalizedSecond = normalizeSampleUtterance(second);
  if (!normalizedFirst || !normalizedSecond) {
    return 0;
  }

  const jaro = jaroDistance(normalizedFirst, normalizedSecond);
  const prefixLimit = 4;
  let prefix = 0;
  for (
    let i = 0;
    i < Math.min(prefixLimit, normalizedFirst.length, normalizedSecond.length);
    i += 1
  ) {
    if (normalizedFirst[i] === normalizedSecond[i]) {
      prefix += 1;
    } else {
      break;
    }
  }

  const prefixScale = 0.1;
  return jaro + prefix * prefixScale * (1 - jaro);
};

export const getSampleUtteranceTokenDelta = (input: string, sample: string): number => {
  const inputTokens = tokenizeSampleUtterance(stripSampleUtteranceFillers(input));
  const sampleTokens = tokenizeSampleUtterance(sample);
  return inputTokens.length - sampleTokens.length;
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
    let toolName: string | undefined;
    let spokenOverview: string | undefined;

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
      const rawToolName = (entry as { toolName?: unknown }).toolName;
      if (typeof rawToolName === 'string' && rawToolName.trim()) {
        toolName = rawToolName.trim();
      }
      const rawSpokenOverview = (entry as { spokenOverview?: unknown }).spokenOverview;
      if (typeof rawSpokenOverview === 'string' && rawSpokenOverview.trim()) {
        spokenOverview = rawSpokenOverview.trim();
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
    if (toolName) config.toolName = toolName;
    if (spokenOverview) config.spokenOverview = spokenOverview;
    normalized.push(config);
  });

  return normalized;
};

/**
 * Extract just the utterance strings from SampleUtteranceConfig[].
 * Useful for backward compatibility where only string[] is needed.
 */
export const extractUtteranceStrings = (configs: SampleUtteranceConfig[]): string[] => {
  return configs.map(config => config.utterance);
};
