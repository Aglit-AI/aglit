/**
 * Gibberish Filter
 *
 * Minimal filter that only catches truly empty transcriptions.
 * Intent validation via LLM handles everything else.
 */

export interface GibberishFilterResult {
  /** Whether the text appears to be gibberish */
  isGibberish: boolean;
  /** Confidence level of the detection */
  confidence: 'high' | 'medium' | 'low';
  /** Reason for filtering (for debugging) */
  reason?: string;
}

/**
 * Filter only empty transcriptions.
 * Everything else passes through for LLM intent validation.
 *
 * @param text - The transcription to filter
 * @returns FilterResult indicating if text is empty/gibberish
 */
export function filterGibberish(text: string): GibberishFilterResult {
  if (!text) {
    return { isGibberish: true, confidence: 'high', reason: 'empty' };
  }

  const cleaned = text.trim();

  if (!cleaned) {
    return { isGibberish: true, confidence: 'high', reason: 'empty_after_trim' };
  }

  // Everything else passes through - let LLM decide
  return { isGibberish: false, confidence: 'high' };
}
