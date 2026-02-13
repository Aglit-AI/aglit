import { normalizeLanguageCode, type PrimaryLanguageCode } from '@aglit-ai/types';
import { getApprovalKeywords } from './voice-approval-keywords';

const CJK_LANGS = new Set<PrimaryLanguageCode>(['zh', 'ja', 'ko', 'yue']);

function normalizeForTokenMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeForCjkMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFC')
    .replace(/[\s,!.?，。！？、]+/g, '')
    .trim();
}

/**
 * True only when the utterance itself exactly matches a known approve/reject phrase.
 * This is used as a wake-word bypass for pending-approval handling.
 */
export function isExactApprovalIntentPhrase(text: string, language?: string): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) {
    return false;
  }

  const lang = normalizeLanguageCode(language);
  const keywords = getApprovalKeywords(lang);
  const exactKeywords = [...keywords.approve, ...keywords.approveAll, ...keywords.reject];

  if (CJK_LANGS.has(lang)) {
    const normalizedText = normalizeForCjkMatch(trimmed);
    if (!normalizedText) {
      return false;
    }
    return exactKeywords.some(keyword => normalizeForCjkMatch(keyword) === normalizedText);
  }

  const normalizedText = normalizeForTokenMatch(trimmed);
  if (!normalizedText) {
    return false;
  }
  return exactKeywords.some(keyword => normalizeForTokenMatch(keyword) === normalizedText);
}
