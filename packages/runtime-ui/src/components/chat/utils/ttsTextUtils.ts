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
 * Uses negative lookbehind to avoid matching ${action:...} namespace markers.
 */
const ANIMATION_MARKER_REGEX = /(?<!\$)\{(\w+)(?::[^}]+)?\}/g;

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
const SSML_OTHER_TAGS_REGEX = /<\/?(?:prosody|emphasis|say-as|voice|sub|lang|p|s)[^>]*>/gi;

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
export function stripPhonemeSyntax(
  text: string,
  options?: { preserveWhitespace?: boolean }
): string {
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

  if (!options?.preserveWhitespace) {
    // Clean up extra whitespace
    result = result.replace(/\s+/g, ' ').trim();
  }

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

/**
 * Regular expression to match namespace markers: ${action:greet}, ${emotion:happy}
 * These are used for TTS actions/emotions but should be stripped from display text.
 */
const ACTION_EMOTION_MARKER_REGEX = /\$\{(?:action|emotion):[\w]+(?::[^}|]+)?\}\s*/gi;

/**
 * Regular expression to match knowledge markers with optional fallback: ${knowledge:firstName || 'there'}
 * Captures: varName (group 1), fallback value (group 2, optional)
 */
const KNOWLEDGE_MARKER_REGEX = /,?\s*\$\{knowledge:(\w+)(?:\s*\|\|\s*['"]([^'"]+)['"])?\}/g;

function resolveOsLabel(): string | undefined {
  const electronPlatform =
    typeof window !== 'undefined' ? (window as any).electronAPI?.platform : undefined;
  const navigatorPlatform =
    typeof navigator !== 'undefined'
      ? ((navigator as any).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent)
      : undefined;
  const rawPlatform =
    typeof electronPlatform === 'string' && electronPlatform.trim().length > 0
      ? electronPlatform
      : typeof navigatorPlatform === 'string'
        ? navigatorPlatform
        : undefined;

  if (!rawPlatform) return undefined;

  const value = rawPlatform.toLowerCase();
  if (value.includes('mac') || value.includes('darwin')) return 'macOS';
  if (value.includes('win')) return 'Windows';
  if (value.includes('linux')) return 'Linux';
  if (value.includes('android')) return 'Android';
  if (value.includes('ios') || value.includes('iphone') || value.includes('ipad')) return 'iOS';
  return rawPlatform.trim() || undefined;
}

/**
 * User info for variable substitution (matches server-side UserInfoVariables)
 */
export interface UserInfoForSubstitution {
  firstName?: string;
  lastName?: string;
  name?: string;
  email?: string;
  currentTime?: string;
  os?: string;
}

const EMAIL_LOCAL_SEPARATORS = /[._+\-]/;

export function resolveUserGivenName(userInfo?: UserInfoForSubstitution): string | undefined {
  const explicit = userInfo?.firstName?.trim();
  if (explicit) return explicit;

  const displayFirst = userInfo?.name?.trim().split(/\s+/).find(Boolean);
  if (displayFirst) return displayFirst;

  const local = userInfo?.email?.trim().split('@')[0];
  if (!local) return undefined;
  const rawToken = local.split(EMAIL_LOCAL_SEPARATORS).find(part => /[A-Za-z]/.test(part));
  if (!rawToken) return undefined;
  const token = rawToken.replace(/[^A-Za-z'-]/g, '');
  if (!token) return undefined;
  return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
}

/**
 * Substitute knowledge variables with actual values.
 * Handles ${knowledge:firstName}, ${knowledge:firstName || 'there'}, etc.
 *
 * @param text - Text containing knowledge markers
 * @param userInfo - User info for substitution
 * @returns Text with knowledge variables substituted
 *
 * @example
 * substituteKnowledgeVariables("Hey ${knowledge:firstName}!", { email: "sam@example.com" })
 * // Returns: "Hey Sam!"
 *
 * @example
 * substituteKnowledgeVariables("Hey ${knowledge:firstName || 'there'}!", {})
 * // Returns: "Hey there!" (uses fallback)
 */
export function substituteKnowledgeVariables(
  text: string,
  userInfo?: UserInfoForSubstitution
): string {
  if (!text || !text.includes('${knowledge:')) return text;

  // Build variables map with currentTime
  const vars: UserInfoForSubstitution = {
    ...userInfo,
    firstName: resolveUserGivenName(userInfo),
    currentTime: new Date().toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }),
    os: userInfo?.os ?? resolveOsLabel(),
  };

  // Reset regex state
  KNOWLEDGE_MARKER_REGEX.lastIndex = 0;

  const result = text.replace(KNOWLEDGE_MARKER_REGEX, (match, varName, fallback) => {
    const value = vars[varName as keyof UserInfoForSubstitution];
    if (value) {
      // Keep the leading comma/space if present, add the value
      const prefix = match.startsWith(',') ? ', ' : match.match(/^\s*/)?.[0] || '';
      return prefix + value;
    }
    // Use fallback if provided, otherwise remove
    if (fallback) {
      const prefix = match.startsWith(',') ? ', ' : match.match(/^\s*/)?.[0] || '';
      return prefix + fallback;
    }
    return '';
  });

  return result.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Strip namespace markers from text for display purposes.
 * Handles ${action:...}, ${emotion:...} markers.
 * Note: Use substituteKnowledgeVariables first to handle knowledge markers.
 *
 * @param text - Text potentially containing namespace markers
 * @returns Clean text with action/emotion markers removed
 *
 * @example
 * stripNamespaceMarkers("${action:greet} Hey there! ${emotion:happy} How are you?")
 * // Returns: "Hey there! How are you?"
 */
export function stripNamespaceMarkers(text: string): string {
  if (!text || !text.includes('${')) return text;
  return text
    .replace(ACTION_EMOTION_MARKER_REGEX, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Strip all TTS formatting from text for clean display.
 * Combines phoneme stripping, knowledge substitution, and action/emotion removal.
 *
 * @param text - Text potentially containing TTS formatting
 * @param userInfo - Optional user info for knowledge variable substitution
 * @returns Clean text suitable for display
 *
 * @example
 * stripAllTTSFormatting("${action:wave} Hey ${knowledge:firstName}!", { email: "sam@example.com" })
 * // Returns: "Hey Sam!"
 */
export function stripAllTTSFormatting(
  text: string,
  userInfo?: UserInfoForSubstitution,
  options?: { preserveWhitespace?: boolean }
): string {
  if (!text) return text;
  // Order: phonemes -> knowledge substitution -> action/emotion stripping
  let result = stripPhonemeSyntax(text, options);
  result = substituteKnowledgeVariables(result, userInfo);
  result = stripNamespaceMarkers(result);
  if (!options?.preserveWhitespace) {
    result = result.replace(/\s+/g, ' ').trim();
  }
  return result;
}
