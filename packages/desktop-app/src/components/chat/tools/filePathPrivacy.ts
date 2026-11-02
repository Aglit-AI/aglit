const SESSION_TOKEN_PREFIX = '[session]';

type SessionRange = {
  normalized: string;
  start: number;
  end: number;
};

const findSessionRange = (value: string): SessionRange | null => {
  const normalized = value.replace(/\\/g, '/');
  const lower = normalized.toLowerCase();
  const markerIndex = lower.indexOf('/agents/');
  const fallbackIndex = markerIndex >= 0 ? markerIndex : lower.indexOf('agents/');
  if (fallbackIndex < 0) {
    return null;
  }

  const rootMatch = normalized
    .slice(fallbackIndex)
    .match(/^\/?agents\/[^/]+\/sessions\/[^/]+/i);
  if (!rootMatch) {
    return null;
  }

  const end = fallbackIndex + rootMatch[0].length;
  const withoutLeadingSlash = rootMatch[0].replace(/^\/+/, '');
  const segments = withoutLeadingSlash.split('/').filter(Boolean);
  if (segments[0] !== 'agents' || segments[2] !== 'sessions') {
    return null;
  }

  let start = fallbackIndex;
  let cursor = fallbackIndex;
  while (cursor > 0) {
    const previousSlash = normalized.lastIndexOf('/', cursor - 1);
    if (previousSlash < 0) {
      break;
    }
    start = previousSlash;
    const characterBefore = normalized[previousSlash - 1] ?? '';
    if (
      previousSlash === 0 ||
      /\s/.test(characterBefore) ||
      ['"', "'", '(', '[', '{', '=', ':'].includes(characterBefore)
    ) {
      break;
    }
    cursor = previousSlash;
  }

  if (
    start >= 2 &&
    /[A-Za-z]/.test(normalized[start - 2] ?? '') &&
    normalized[start - 1] === ':'
  ) {
    start -= 2;
  }

  return {
    normalized,
    start,
    end,
  };
};

const redactFirstSessionPath = (value: string): string => {
  const range = findSessionRange(value);
  if (!range) {
    return value;
  }
  return `${range.normalized.slice(0, range.start)}${SESSION_TOKEN_PREFIX}${range.normalized.slice(range.end)}`;
};

const redactAllSessionPaths = (value: string): string => {
  let output = value;
  for (;;) {
    const updated = redactFirstSessionPath(output);
    if (updated === output) {
      return output;
    }
    output = updated;
  }
};

const redactSessionToken = (token: string): string => {
  return redactFirstSessionPath(token);
};

export function redactSessionPathForDisplay(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  return redactSessionToken(trimmed);
}

export function redactSessionPathsInText(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  if (!value.trim()) {
    return undefined;
  }
  return value
    .split('\n')
    .map(line => redactAllSessionPaths(line))
    .join('\n');
}
