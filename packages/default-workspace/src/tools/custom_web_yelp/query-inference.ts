const normalizeWhitespace = (value: string): string => value.trim().replace(/\s+/g, ' ');

const SEARCH_PATTERNS = [
  /(?:search(?:\s+yelp)?|find|look\s+for|browse)\s+(?:for\s+)?(.+?)(?:\s+(?:near|in|around|at)\b|$)/i,
  /(?:best|top|good)\s+(.+?)(?:\s+(?:near|in|around|at)\b|$)/i,
];

const stripSearchNoise = (value: string): string => {
  const normalized = normalizeWhitespace(value)
    .replace(/^[,:;\-]+|[,:;.!?]+$/g, '')
    .replace(/^(?:the|some)\s+/i, '')
    .replace(/^(?:best|top|good)\s+/i, '')
    .replace(/^(?:places?|restaurants?|spots?)\s+(?:for\s+)?/i, '')
    .replace(/\s+(?:on|from)\s+yelp$/i, '')
    .trim();

  if (/^(?:food|restaurants?|places?|spots?)$/i.test(normalized)) {
    return '';
  }

  return normalized;
};

const extractSearchSubject = (reason: string): string | undefined => {
  const normalizedReason = normalizeWhitespace(reason);
  for (const pattern of SEARCH_PATTERNS) {
    const match = normalizedReason.match(pattern);
    const candidate = match?.[1] ? stripSearchNoise(match[1]) : '';
    if (candidate) {
      return candidate;
    }
  }
  return undefined;
};

export const inferFindFoodQuery = (params: {
  query?: string;
  toolReason?: string;
  parentToolReason?: string;
}): string | undefined => {
  const directQuery =
    typeof params.query === 'string' && params.query.trim().length > 0
      ? normalizeWhitespace(params.query)
      : undefined;
  if (directQuery) {
    return directQuery;
  }

  const candidates = [params.toolReason, params.parentToolReason];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || candidate.trim().length === 0) {
      continue;
    }
    const inferred = extractSearchSubject(candidate);
    if (inferred) {
      return inferred;
    }
  }

  return undefined;
};
