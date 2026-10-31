/**
 * Gibberish Filter
 *
 * Filter empty input and unambiguous non-speech before it can interrupt a turn.
 * Preserve short commands, sung syllables and other substantive speech.
 */

export interface VoiceTranscriptionFilterResult {
  /** Whether the text appears to be gibberish */
  isGibberish: boolean;
  /** Confidence level of the detection */
  confidence: 'high' | 'medium' | 'low';
  /** Reason for filtering (for debugging) */
  reason?: string;
}

/**
 * Filter empty input, standalone hesitation and explicit non-speech markers.
 *
 * @param text - The transcription to filter
 * @returns FilterResult indicating if text is empty/gibberish
 */
export function filterVoiceTranscription(text: string): VoiceTranscriptionFilterResult {
  if (!text) {
    return { isGibberish: true, confidence: 'high', reason: 'empty' };
  }

  const cleaned = text.trim();

  if (!cleaned) {
    return { isGibberish: true, confidence: 'high', reason: 'empty_after_trim' };
  }

  // STT may omit the closing bracket on a sound marker. Match only known
  // annotations and whole hesitation-only utterances, never words within speech.
  const nonSpeechMarker =
    /\[(?:sniff(?:ing)?|chuckle(?:s|ing)?|laugh(?:ter|ing)?|cough(?:ing)?|sigh(?:ing)?|breath(?:ing)?|background noise|silence)\]?/gi;
  const withoutMarkers = cleaned
    .replace(nonSpeechMarker, '')
    .replace(/[\s.,!?…]+/g, ' ')
    .trim();
  if (!withoutMarkers) {
    return { isGibberish: true, confidence: 'high', reason: 'non_speech' };
  }
  if (/^(?:(?:um|uh|erm|er|hmm)[\s.,!?…]*)+$/i.test(withoutMarkers)) {
    return { isGibberish: true, confidence: 'high', reason: 'hesitation_only' };
  }

  return { isGibberish: false, confidence: 'high' };
}
