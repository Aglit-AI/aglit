/**
 * Tags used to wrap pasted content in the chat input for pill rendering
 */
const PASTE_TAG_START = '<x_aglit_ai_pasted>';
const PASTE_TAG_END = '</x_aglit_ai_pasted>';

/**
 * Strips <x_aglit_ai_pasted> tags from text, leaving just the content.
 * These tags are used by the frontend to render pasted content as pills.
 */
export function stripPastedTags(text: string): string {
  if (!text) return text;
  return text
    .replace(new RegExp(PASTE_TAG_START, 'g'), '')
    .replace(new RegExp(PASTE_TAG_END, 'g'), '');
}

export { PASTE_TAG_START, PASTE_TAG_END };
