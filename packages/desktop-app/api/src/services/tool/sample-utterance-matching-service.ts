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

const SOUNDEX_MAP: Record<string, string> = {
  b: '1',
  f: '1',
  p: '1',
  v: '1',
  c: '2',
  g: '2',
  j: '2',
  k: '2',
  q: '2',
  s: '2',
  x: '2',
  z: '2',
  d: '3',
  t: '3',
  l: '4',
  m: '5',
  n: '5',
  r: '6',
};

const soundex = (word: string): string => {
  if (!word) return '';
  const normalized = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!normalized) return '';

  const firstChar = normalized[0].toUpperCase();
  const rest = normalized.slice(1);
  let code = firstChar;
  let lastCode = SOUNDEX_MAP[firstChar.toLowerCase()] || ''; // Treat first char as encoded for coalescing check

  for (const char of rest) {
    const mapping = SOUNDEX_MAP[char];
    if (mapping) {
      if (mapping !== lastCode) {
        code += mapping;
        lastCode = mapping;
      }
    } else {
      // Vowels and h, w, y are separators (reset lastCode to allow matching next consonant even if same group)
      // Standard Soundex ignores h and w entirely (doesn't separate), but vowels do separate.
      // For simplicity/robustness with ASR, we treat all non-mapped chars as separators.
      if (char !== 'h' && char !== 'w') {
        lastCode = '';
      }
    }
    if (code.length >= 4) break;
  }

  return code.padEnd(4, '0');
};

const scorePhoneticSimilarity = (first: string, second: string): number => {
  const firstTokens = tokenizeSampleUtterance(first);
  const secondTokens = tokenizeSampleUtterance(second);
  
  if (firstTokens.length === 0 || secondTokens.length === 0) return 0;
  
  // If token counts differ significantly, punishment is high
  const lenDiff = Math.abs(firstTokens.length - secondTokens.length);
  if (lenDiff > 1) return 0; // Too different

  let matches = 0;
  const maxLen = Math.max(firstTokens.length, secondTokens.length);
  
  // Align by simple index for now (assuming similar word order)
  // For better results with inserted/deleted words, we'd need sequence alignment,
  // but for "start local dev" vs "start local dove", direct index is fine.
  for (let i = 0; i < Math.min(firstTokens.length, secondTokens.length); i++) {
    const s1 = soundex(firstTokens[i]);
    const s2 = soundex(secondTokens[i]);
    if (s1 === s2) {
      matches++;
    }
  }

  return matches / maxLen;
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
  const jaroScore = jaro + prefix * prefixScale * (1 - jaro);

  // Blend in phonetic score to help with ASR errors (dev vs dove)
  const phoneticScore = scorePhoneticSimilarity(normalizedFirst, normalizedSecond);
  
  // If phonetic score is high, it boosts the base score
  // This helps when strings are character-different but sound same
  if (phoneticScore >= 0.8) {
    // Boost by up to 15% based on phonetic strength, but don't exceed 1.0
    const boost = 0.15 * phoneticScore;
    return Math.min(1.0, jaroScore + boost);
  }

  return jaroScore;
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
    let disableLLMFollowUp: boolean | undefined;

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
      const rawDisableLLMFollowUp = (entry as { disableLLMFollowUp?: unknown }).disableLLMFollowUp;
      if (typeof rawDisableLLMFollowUp === 'boolean') {
        disableLLMFollowUp = rawDisableLLMFollowUp;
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
    if (disableLLMFollowUp !== undefined) config.disableLLMFollowUp = disableLLMFollowUp;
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
