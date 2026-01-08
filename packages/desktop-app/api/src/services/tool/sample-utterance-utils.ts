export const normalizeSampleUtterance = (value: string): string => {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
};

export const normalizeSampleUtterances = (input: unknown): string[] => {
  if (!Array.isArray(input)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: string[] = [];

  input.forEach(entry => {
    if (typeof entry !== 'string') {
      return;
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      return;
    }
    const key = normalizeSampleUtterance(trimmed);
    if (!key || seen.has(key)) {
      return;
    }
    seen.add(key);
    normalized.push(trimmed);
  });

  return normalized;
};
