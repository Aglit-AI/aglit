const INTERNAL_SPEAK_PATTERNS: RegExp[] = [
  /\[INSTRUCTIONS\]/i,
  /\[SYSTEM HINT\]/i,
  /\[INTERNAL UPDATES\]/i,
  /\[AGENT COORDINATION\]/i,
  /\[USER MESSAGE\]/,
  /\bp1_system\b/i,
  /\bp1_task\b/i,
  /\bp1_chat\b/i,
  /\bTool skipped\b/i,
  /\bWait interrupted\b/i,
  /\bdeploy-\d{8}-/i,
  /\b[a-f0-9]{64}\b/i,
  /\bHTTP\s*[12]0[0-9]\b/i,
  /\bproviderPid\b/i,
  /\btaskRunOwnerId\b/i,
];

const DIRECTOR_SPEAK_REPLACEMENT =
  'Continuing the assigned work. Internal setup details stay in the employee session.';

export const looksLikeCliInternalSpeak = (text: string): boolean =>
  INTERNAL_SPEAK_PATTERNS.some(pattern => pattern.test(text));

export const compactDirectorSummary = (text: string, maxLength = 280): string => {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed) {
    return '';
  }
  if (looksLikeCliInternalSpeak(trimmed)) {
    return DIRECTOR_SPEAK_REPLACEMENT;
  }
  const sentence = trimmed.split(/(?<=[.!?])\s+/)[0] ?? trimmed;
  if (sentence.length <= maxLength) {
    return sentence;
  }
  return `${sentence.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
};

export const sanitizeDirectorSpeakText = (text: string): string => {
  const trimmed = text.trim();
  if (!trimmed) {
    return trimmed;
  }
  return looksLikeCliInternalSpeak(trimmed) ? DIRECTOR_SPEAK_REPLACEMENT : trimmed;
};
