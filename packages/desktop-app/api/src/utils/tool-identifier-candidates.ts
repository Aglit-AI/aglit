const IMPORT_PREFIX_PATTERN = /^import[a-z0-9]+[_-](.+)$/i;

const maybeStripManagedImportPrefix = (value: string): string | null => {
  const match = value.match(IMPORT_PREFIX_PATTERN);
  if (!match) {
    return null;
  }
  const candidate = match[1]?.trim();
  if (!candidate) {
    return null;
  }
  const lowered = candidate.toLowerCase();
  if (
    lowered.startsWith('custom_') ||
    lowered.startsWith('p1_') ||
    lowered.startsWith('p2_') ||
    lowered.startsWith('p3_') ||
    lowered.startsWith('mcp__')
  ) {
    return candidate;
  }
  return null;
};

const pushCandidate = (
  target: string[],
  seen: Set<string>,
  value: string | null | undefined
): void => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return;
  }
  const lowered = trimmed.toLowerCase();
  if (seen.has(lowered)) {
    return;
  }
  seen.add(lowered);
  target.push(trimmed);
};

export const listToolIdentifierCandidates = (value: string | undefined | null): string[] => {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized) {
    return [];
  }

  const candidates: string[] = [];
  const seen = new Set<string>();
  const queue: string[] = [normalized];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) {
      continue;
    }

    const beforeLength = candidates.length;
    pushCandidate(candidates, seen, current);
    if (candidates.length === beforeLength) {
      continue;
    }

    const lowered = current.toLowerCase();
    if (lowered !== current) {
      queue.push(lowered);
    }

    if (current.includes('__')) {
      const suffix = current
        .split('__')
        .map(segment => segment.trim())
        .filter(Boolean)
        .pop();
      if (suffix) {
        queue.push(suffix);
      }
    }

    if (current.includes(':')) {
      const suffix = current
        .split(':')
        .map(segment => segment.trim())
        .filter(Boolean)
        .pop();
      if (suffix) {
        queue.push(suffix);
      }
    }

    const strippedManagedPrefix = maybeStripManagedImportPrefix(current);
    if (strippedManagedPrefix) {
      queue.push(strippedManagedPrefix);
    }
  }

  return candidates;
};
