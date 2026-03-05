import type { SessionTodoItem } from '@aglit-ai/types';

export const PENDING_NEW_CHAT_SESSION_KEY = '__new-chat-draft__';

export const fallbackExamplePhrases = [
  'Summarize what I need to do today',
  'Review my inbox priorities',
  'Create a plan for this project',
  'Help me debug an issue',
  'Draft a response for me',
];

export const normalizeExamplePhrases = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(entry => {
      if (typeof entry === 'string') {
        return entry.trim();
      }
      if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as { phrase?: unknown }).phrase === 'string'
      ) {
        return ((entry as { phrase: string }).phrase ?? '').trim();
      }
      return '';
    })
    .filter(Boolean);
};

export const mergeExamplePhrases = (
  ...groups: Array<readonly string[] | null | undefined>
): string[] => {
  const seen = new Set<string>();
  const merged: string[] = [];

  groups.forEach(group => {
    if (!group) {
      return;
    }
    group.forEach(entry => {
      const normalized = entry.trim();
      if (!normalized) {
        return;
      }
      const key = normalized.toLowerCase();
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      merged.push(normalized);
    });
  });

  return merged;
};

export const normalizeTodos = (items: unknown[]): SessionTodoItem[] => {
  return items.filter(item => item && typeof item === 'object') as SessionTodoItem[];
};
