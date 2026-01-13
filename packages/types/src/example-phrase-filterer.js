'use strict';
Object.defineProperty(exports, '__esModule', { value: true });
exports.examplePhrasesToStrings =
  exports.filterExamplePhrasesByTags =
  exports.normalizeExamplePhraseList =
  exports.normalizeExamplePhrase =
    void 0;
const normalizeExamplePhraseTags = value => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const seen = new Set();
  const normalized = [];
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
const normalizeExamplePhrase = input => {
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
  const tags = normalizeExamplePhraseTags(input.tags);
  return tags && tags.length > 0 ? { phrase, tags } : { phrase };
};
exports.normalizeExamplePhrase = normalizeExamplePhrase;
const normalizeExamplePhraseList = phrases => {
  if (!Array.isArray(phrases)) {
    return [];
  }
  const byPhrase = new Map();
  phrases.forEach(entry => {
    const normalized = (0, exports.normalizeExamplePhrase)(entry);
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
exports.normalizeExamplePhraseList = normalizeExamplePhraseList;
const filterExamplePhrasesByTags = (phrases, tagFilter) => {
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
    return tags.some(tag => filterSet.has(tag.trim().toLowerCase()));
  });
};
exports.filterExamplePhrasesByTags = filterExamplePhrasesByTags;
const examplePhrasesToStrings = phrases =>
  phrases
    .map(example => example.phrase.trim())
    .filter((phrase, index, array) => phrase && array.indexOf(phrase) === index);
exports.examplePhrasesToStrings = examplePhrasesToStrings;
