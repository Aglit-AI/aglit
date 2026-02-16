/**
 * Shared speech text normalization for all TTS entry points.
 *
 * Keep this module provider-agnostic so every voice path (voice queue, Kokoro bridge,
 * custom endpoint bridge) can apply identical pronunciation fixes.
 */

/**
 * Expand compact technical tokens so TTS reads them naturally.
 *
 * Examples:
 * - "foo.bar" -> "foo dot bar"
 * - "foo/bar" -> "foo slash bar"
 * - "foo_bar" -> "foo underscore bar"
 * - "allen@aglit.ai" -> "foo at bar dot com"
 * - "AI" -> "A I"
 * - "meshy.ai" -> "meshy dot A I"
 */
export function expandTechnicalSeparatorsForSpeech(text: string): string {
  if (!text) {
    return text;
  }

  let result = text;

  // Convert dot-separated tokens, but keep decimal numbers as-is (e.g., 3.14).
  result = result.replace(/([A-Za-z0-9])\.([A-Za-z0-9])/g, (_match, left, right) => {
    if (/\d/.test(left) && /\d/.test(right)) {
      return `${left}.${right}`;
    }
    return `${left} dot ${right}`;
  });

  result = result.replace(/([A-Za-z0-9])\/([A-Za-z0-9])/g, '$1 slash $2');
  result = result.replace(/([A-Za-z0-9])_([A-Za-z0-9])/g, '$1 underscore $2');
  result = result.replace(/([A-Za-z0-9])@([A-Za-z0-9])/g, '$1 at $2');
  // Force the .ai top-level domain to be spelled as letters for clearer TTS.
  result = result.replace(/\bdot ai\b/gi, 'dot A I');
  result = result.replace(/\bAI\b/g, 'A I');

  return result;
}

/**
 * Normalize plain speech text before synthesis.
 * This is intentionally conservative so visible UI text can remain unchanged.
 */
export function normalizeSpeechTextForTts(text: string): string {
  return expandTechnicalSeparatorsForSpeech(text).replace(/\s+/g, ' ').trim();
}
