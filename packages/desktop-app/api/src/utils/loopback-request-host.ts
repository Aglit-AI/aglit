type RequestHeaders = Record<string, string | string[] | undefined> | undefined;

const firstHeaderValue = (value: string | string[] | undefined): string | null => {
  if (typeof value === 'string') {
    return value;
  }
  return Array.isArray(value) && typeof value[0] === 'string' ? value[0] : null;
};

const extractHostname = (value: string): string => {
  const first = value
    .split(',')
    .map(entry => entry.trim())
    .find(Boolean);
  if (!first) {
    return '';
  }

  if (first.startsWith('[')) {
    const closingBracket = first.indexOf(']');
    return (closingBracket >= 0 ? first.slice(1, closingBracket) : first).toLowerCase();
  }

  return first.split(':')[0]?.trim().toLowerCase() || '';
};

const isLoopbackHostname = (hostname: string): boolean =>
  hostname === 'localhost' ||
  hostname === '127.0.0.1' ||
  hostname === '::1' ||
  hostname.endsWith('.localhost');

/**
 * Resolve the client-visible host for routes that must only expose local APIs.
 * A trusted reverse proxy may rewrite Host to localhost while retaining the
 * public origin in X-Forwarded-Host, so the forwarded host must take precedence.
 */
export const isLoopbackRequestHost = (headers: RequestHeaders): boolean => {
  const forwardedHost = firstHeaderValue(headers?.['x-forwarded-host']);
  if (forwardedHost?.trim()) {
    return isLoopbackHostname(extractHostname(forwardedHost));
  }

  const host = firstHeaderValue(headers?.host);
  return host ? isLoopbackHostname(extractHostname(host)) : false;
};
