const MAX_SUGGESTED_INTRO_PHRASE_LENGTH = 180;

const stripMemoryPrefix = (line: string): string =>
  line.replace(
    /^(memory|memories|preference|preferences|user preference|user preferences|note|notes)\s*[:\-]\s*/i,
    ''
  );

const normalizeFocusLine = (line: string): string => {
  const collapsed = stripMemoryPrefix(line.trim().replace(/\s+/g, ' '))
    .replace(/[“”]/g, '"')
    .trim();
  if (!collapsed) {
    return '';
  }
  if (/^i\s+/i.test(collapsed)) {
    return collapsed.replace(/^i\s+/i, 'that you ');
  }
  if (/^my\s+/i.test(collapsed)) {
    return collapsed.replace(/^my\s+/i, 'your ');
  }
  return collapsed;
};

const truncatePhrase = (text: string, maxLength: number): string => {
  if (text.length <= maxLength) {
    return text;
  }
  const candidate = text.slice(0, Math.max(0, maxLength - 1));
  const splitAt = candidate.lastIndexOf(' ');
  const safeSlice = splitAt > Math.floor(maxLength * 0.6) ? candidate.slice(0, splitAt) : candidate;
  return `${safeSlice.trim()}…`;
};

const extractMemoryFocus = (memoryText: string): string | null => {
  const lines = memoryText
    .split(/\r?\n/g)
    .map(line =>
      line
        .trim()
        .replace(/^[-*]\s+/, '')
        .replace(/^\d+\.\s+/, '')
    )
    .filter(Boolean)
    .filter(line => !line.startsWith('#') && !line.startsWith('```'));

  for (const line of lines) {
    const normalized = normalizeFocusLine(line);
    if (normalized.length >= 8 && /[a-z]/i.test(normalized)) {
      return normalized;
    }
  }

  const fallback = normalizeFocusLine(memoryText);
  return fallback.length >= 8 ? fallback : null;
};

export const buildIntroPhraseFromMemory = (memoryText: string): string | null => {
  const focus = extractMemoryFocus(memoryText);
  if (!focus) {
    return null;
  }

  const cleanedFocus = focus.replace(/[.!?]+$/g, '').trim();
  if (cleanedFocus.length < 8) {
    return null;
  }

  const prefix = 'Welcome back. I remember ';
  const suffix = '.';
  const maxFocusLength = Math.max(
    16,
    MAX_SUGGESTED_INTRO_PHRASE_LENGTH - prefix.length - suffix.length
  );
  const clippedFocus = truncatePhrase(cleanedFocus, maxFocusLength);
  const phrase = `${prefix}${clippedFocus}${suffix}`;
  return phrase.length <= MAX_SUGGESTED_INTRO_PHRASE_LENGTH
    ? phrase
    : truncatePhrase(phrase, MAX_SUGGESTED_INTRO_PHRASE_LENGTH);
};
