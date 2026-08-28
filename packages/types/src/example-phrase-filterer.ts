import type { P1AgentExamplePhrase as AgentExamplePhrase } from './generated/tool-schemas';

export type ExamplePhraseWithTags = AgentExamplePhrase & { tags?: string[] };
type MaybeExamplePhrase = ExamplePhraseWithTags | string | null | undefined;

const normalizeExamplePhraseTags = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  value.forEach(entry => {
    if (typeof entry !== 'string') {
      return;
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      return;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    normalized.push(trimmed);
  });
  return normalized.length > 0 ? normalized : undefined;
};

export const normalizeExamplePhrase = (input: MaybeExamplePhrase): ExamplePhraseWithTags | null => {
  if (input == null) {
    return null;
  }

  if (typeof input === 'string') {
    const phrase = input.trim();
    if (!phrase) {
      return null;
    }
    return { phrase };
  }

  const phrase = (input.phrase || '').trim();
  if (!phrase) {
    return null;
  }

  const tags = normalizeExamplePhraseTags((input as ExamplePhraseWithTags).tags);
  return tags && tags.length > 0 ? { phrase, tags } : { phrase };
};

export const normalizeExamplePhraseList = (
  phrases?: MaybeExamplePhrase[] | null
): ExamplePhraseWithTags[] => {
  if (!Array.isArray(phrases)) {
    return [];
  }

  const byPhrase = new Map<string, ExamplePhraseWithTags>();
  phrases.forEach(entry => {
    const normalized = normalizeExamplePhrase(entry);
    if (!normalized) {
      return;
    }
    const key = normalized.phrase.toLowerCase();
    const existing = byPhrase.get(key);
    if (!existing) {
      const tags = Array.isArray(normalized.tags) ? [...normalized.tags] : undefined;
      byPhrase.set(key, tags ? { ...normalized, tags } : normalized);
      return;
    }

    const incomingTags = normalized.tags;
    if (!incomingTags || incomingTags.length === 0) {
      return;
    }
    const currentTags = Array.isArray(existing.tags) ? [...existing.tags] : [];
    const existingSet = new Set(currentTags.map(tag => tag.toLowerCase()));
    let changed = false;
    for (const tag of incomingTags) {
      const trimmed = tag.trim();
      if (!trimmed) {
        continue;
      }
      const keyTag = trimmed.toLowerCase();
      if (!existingSet.has(keyTag)) {
        existingSet.add(keyTag);
        currentTags.push(trimmed);
        changed = true;
      }
    }
    if (changed) {
      existing.tags = currentTags;
    }
  });

  return Array.from(byPhrase.values());
};

export const filterExamplePhrasesByTags = (
  phrases: ReadonlyArray<ExamplePhraseWithTags>,
  tagFilter?: string | string[] | null
): ExamplePhraseWithTags[] => {
  if (!phrases || phrases.length === 0) {
    return [];
  }
  if (tagFilter == null || (Array.isArray(tagFilter) && tagFilter.length === 0)) {
    return [...phrases];
  }

  const filters = (Array.isArray(tagFilter) ? tagFilter : [tagFilter])
    .map(tag => (typeof tag === 'string' ? tag.trim().toLowerCase() : ''))
    .filter(Boolean);

  if (filters.length === 0) {
    return Array.from(phrases);
  }

  const filterSet = new Set(filters);
  return phrases.filter(phrase => {
    const tags = Array.isArray(phrase.tags) ? phrase.tags : undefined;
    if (!tags || tags.length === 0) {
      return false;
    }
    return tags.some((tag: string) => filterSet.has(tag.trim().toLowerCase()));
  });
};

export const examplePhrasesToStrings = (
  phrases: ReadonlyArray<ExamplePhraseWithTags | string | null | undefined>
): string[] =>
  phrases
    .map(example => {
      if (typeof example === 'string') {
        return example.trim();
      }
      if (example && typeof example === 'object' && typeof example.phrase === 'string') {
        return example.phrase.trim();
      }
      return '';
    })
    .filter((phrase, index, array) => phrase && array.indexOf(phrase) === index);
