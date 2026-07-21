const DEFAULT_CHAT_INPUT_PLACEHOLDER = 'Ask a follow-up question…';
const DEFAULT_CHAT_INPUT_PLACEHOLDER_HINTS = ['Aa'];
const MAX_CHAT_INPUT_PLACEHOLDER_HINTS = 6;

export function resolveChatInputPlaceholderHints(
  examplePhrases: readonly string[] | null | undefined
): string[] {
  if (!Array.isArray(examplePhrases)) {
    return [...DEFAULT_CHAT_INPUT_PLACEHOLDER_HINTS];
  }

  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const phrase of examplePhrases) {
    const trimmed = phrase.trim();
    if (!trimmed) {
      continue;
    }

    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    normalized.push(trimmed);
    if (normalized.length >= MAX_CHAT_INPUT_PLACEHOLDER_HINTS) {
      break;
    }
  }

  return normalized.length > 0 ? normalized : [...DEFAULT_CHAT_INPUT_PLACEHOLDER_HINTS];
}

export function resolveChatInputPlaceholder({
  explicitPlaceholder,
  rotatingPlaceholder,
}: {
  explicitPlaceholder?: string;
  rotatingPlaceholder?: string;
}): string {
  if (typeof explicitPlaceholder === 'string' && explicitPlaceholder.trim().length > 0) {
    return explicitPlaceholder;
  }

  if (typeof rotatingPlaceholder === 'string' && rotatingPlaceholder.trim().length > 0) {
    return rotatingPlaceholder.trim();
  }

  return DEFAULT_CHAT_INPUT_PLACEHOLDER;
}
