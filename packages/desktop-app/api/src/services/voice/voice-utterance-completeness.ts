// Patterns that suggest INCOMPLETE utterance (user paused mid-sentence)
const INCOMPLETE_PATTERNS = {
  // Explicit ellipsis indicates user cut off mid-thought
  ellipsis: /(\.\.\.|…)\s*$/i,
  // Trailing filler words/particles (user is thinking)
  fillers: /\b(um|uh|like|so|and|but|or|because|if|when|that|the|a|an)\s*$/i,
  // Command without object (e.g., "go to" without destination)
  partialCommand:
    /\b(go to|open|search for|search|find|show me|show|take me to|navigate to|look up|look for)\s*$/i,
  // Trailing preposition (incomplete phrase)
  trailingPrep: /\b(to|for|with|in|on|at|from|about|of)\s*$/i,
  // Trailing conjunction
  trailingConj: /\b(and|or|but|then|also)\s*$/i,
  // Very short (1-2 words) non-continuation phrases might be incomplete
  // (handled separately in checkCompleteness)
};

// Patterns that suggest COMPLETE utterance
const COMPLETE_PATTERNS = {
  // Ends with proper punctuation (from STT)
  punctuated: /[.!?]$/,
  // Short complete phrases
  shortComplete:
    /^(yes|no|yeah|yep|nope|okay|ok|sure|thanks|stop|cancel|never ?mind|go ahead|do it|that's? (it|all|fine)|done|correct|right)\s*$/i,
  // Questions (complete thought)
  question: /\?$/,
};

/**
 * Check if an utterance appears complete or incomplete.
 * Returns 'complete', 'incomplete', or 'uncertain'.
 */
export function checkCompleteness(transcription: string): 'complete' | 'incomplete' | 'uncertain' {
  const text = transcription.trim();
  if (!text) {
    return 'uncertain';
  }

  if (INCOMPLETE_PATTERNS.ellipsis.test(text)) {
    return 'incomplete';
  }

  const endsWithQuestion = /\?$/.test(text);
  const endsWithExclamation = /!$/.test(text);
  const textWithoutPunct = text.replace(/[.!?]+$/g, '').trim();
  const incompleteTarget = textWithoutPunct || text;
  const wordCount = text.split(/\s+/).length;

  // Check INCOMPLETE patterns first when punctuation isn't a strong completion signal
  if (!endsWithQuestion && !endsWithExclamation) {
    if (INCOMPLETE_PATTERNS.fillers.test(incompleteTarget)) {
      return 'incomplete';
    }
    if (INCOMPLETE_PATTERNS.partialCommand.test(incompleteTarget)) {
      return 'incomplete';
    }
    if (INCOMPLETE_PATTERNS.trailingPrep.test(incompleteTarget)) {
      return 'incomplete';
    }
    if (INCOMPLETE_PATTERNS.trailingConj.test(incompleteTarget)) {
      return 'incomplete';
    }
  }

  // Check COMPLETE patterns first
  if (COMPLETE_PATTERNS.punctuated.test(text)) {
    return 'complete';
  }
  if (COMPLETE_PATTERNS.shortComplete.test(text)) {
    return 'complete';
  }
  if (COMPLETE_PATTERNS.question.test(text)) {
    return 'complete';
  }

  // Very short phrases (1-2 words) that aren't known complete phrases are uncertain
  if (wordCount <= 2 && !COMPLETE_PATTERNS.shortComplete.test(text)) {
    return 'uncertain';
  }

  // Longer phrases without incomplete markers are likely complete
  if (wordCount >= 4) {
    return 'complete';
  }

  return 'uncertain';
}

