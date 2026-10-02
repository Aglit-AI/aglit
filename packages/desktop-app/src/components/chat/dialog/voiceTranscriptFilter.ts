const normalizeVoiceTranscript = (value: string): string =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}\s'".,!?-]/gu, '');

const areLikelyDuplicateTranscriptions = (a: string, b: string): boolean => {
  const left = normalizeVoiceTranscript(a);
  const right = normalizeVoiceTranscript(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length >= 8 && right.length >= 8) {
    return left.includes(right) || right.includes(left);
  }
  return false;
};

export function isLegacyDuplicateVoiceTranscript(
  previous: { text: string; timestamp: number } | null,
  text: string,
  now: number,
  isLocalDesktop: boolean
): boolean {
  // Browser Realtime already deduplicates endpoint/delegation IDs. Two user turns may
  // legitimately repeat the same words; the Cartesia fuzzy time gate must not drop one.
  return Boolean(
    isLocalDesktop &&
    previous &&
    now - previous.timestamp < 1500 &&
    areLikelyDuplicateTranscriptions(previous.text, text)
  );
}
