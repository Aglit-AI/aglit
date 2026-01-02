/**
 * TTS Text Utilities
 *
 * Utilities for handling TTS-specific text formatting like IPA phoneme syntax,
 * SSML markup, and animation markers. These syntaxes allow controlling
 * pronunciation and triggering animations while displaying clean text to users.
 */

/**
 * Regular expression to match animation markers: {wave}, {nod:loop}, {thinking:2.5}
 * These are stripped from display text but used for animation scheduling.
 */
const ANIMATION_MARKER_REGEX = /\{(\w+)(?::[^}]+)?\}/g;

/**
 * Regular expression to match Misaki IPA phoneme syntax: [word](/phonemes/)
 * Captures the display word (group 1) and removes the phoneme annotation.
 *
 * Examples:
 *   - "[Aglit](/ˈæɡlɪt/)" -> "Aglit"
 *   - "[GIF](/dʒɪf/)" -> "GIF"
 *   - "Hello, [Aglit](/ˈæɡlɪt/)!" -> "Hello, Aglit!"
 */
const PHONEME_SYNTAX_REGEX = /\[([^\]]+)\]\(\/[^)]+\/\)/g;

/**
 * Regular expression to match SSML <phoneme> tags.
 * Captures the display word and removes the SSML markup.
 *
 * Examples:
 *   - '<phoneme alphabet="ipa" ph="ˈæɡlɪt">Aglit</phoneme>' -> "Aglit"
 */
const SSML_PHONEME_REGEX = /<phoneme[^>]*>([^<]*)<\/phoneme>/gi;

/**
 * Regular expression to match SSML <break> tags.
 * Replaces with appropriate punctuation for display.
 */
const SSML_BREAK_REGEX = /<break[^>]*\/?>/gi;

/**
 * Regular expression to match <speak> wrapper tags.
 */
const SSML_SPEAK_REGEX = /<\/?speak[^>]*>/gi;

/**
 * Regular expression to match other common SSML tags.
 */
const SSML_OTHER_TAGS_REGEX =
  /<\/?(?:prosody|emphasis|say-as|voice|sub|lang|p|s)[^>]*>/gi;

/**
 * Strip all TTS pronunciation syntax from text for display purposes.
 * Handles both Misaki syntax [word](/phonemes/) and SSML markup.
 *
 * @param text - Text potentially containing pronunciation syntax
 * @returns Clean text with all pronunciation syntax removed
 *
 * @example
 * stripPhonemeSyntax("Hello, I'm [Aglit](/ˈæɡlɪt/).")
 * // Returns: "Hello, I'm Aglit."
 *
 * @example
 * stripPhonemeSyntax('<speak>Hello, <phoneme alphabet="ipa" ph="ˈæɡlɪt">Aglit</phoneme></speak>')
 * // Returns: "Hello, Aglit"
 */
export function stripPhonemeSyntax(text: string): string {
  if (!text) return text;

  let result = text;

  // Strip animation markers: {wave}, {nod:loop} -> ""
  result = result.replace(ANIMATION_MARKER_REGEX, '');

  // Strip Misaki syntax: [word](/phonemes/) -> word
  result = result.replace(PHONEME_SYNTAX_REGEX, '$1');

  // Strip SSML <phoneme> tags: <phoneme ...>word</phoneme> -> word
  result = result.replace(SSML_PHONEME_REGEX, '$1');

  // Remove <break> tags (they don't have visible content)
  result = result.replace(SSML_BREAK_REGEX, ' ');

  // Remove <speak> wrapper tags
  result = result.replace(SSML_SPEAK_REGEX, '');

  // Remove other SSML tags but keep content
  result = result.replace(SSML_OTHER_TAGS_REGEX, '');

  // Clean up extra whitespace
  result = result.replace(/\s+/g, ' ').trim();

  return result;
}

/**
 * Check if text contains any TTS pronunciation syntax.
 *
 * @param text - Text to check
 * @returns true if text contains Misaki or SSML pronunciation syntax
 */
export function hasPhonemeSyntax(text: string): boolean {
  if (!text) return false;

  // Reset regex state for global regexes
  PHONEME_SYNTAX_REGEX.lastIndex = 0;
  SSML_PHONEME_REGEX.lastIndex = 0;

  return PHONEME_SYNTAX_REGEX.test(text) || SSML_PHONEME_REGEX.test(text);
}

/**
 * Check if text contains SSML markup.
 *
 * @param text - Text to check
 * @returns true if text contains SSML tags
 */
export function hasSSMLSyntax(text: string): boolean {
  if (!text) return false;
  return /<[a-z]+[^>]*>/i.test(text);
}
