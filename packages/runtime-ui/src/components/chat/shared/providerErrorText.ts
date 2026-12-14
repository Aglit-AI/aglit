/**
 * A failure the service reports as its own (5xx) is not an account problem, even when its
 * reason quotes a 401 or 403 from further down, e.g. "unexpected status 503 ... (403 ...)".
 */
export const reportsServerFault = (value: string): boolean =>
  /\b(?:unexpected status|https?|status|error)\s*:?\s*5\d\d\b/i.test(value);
