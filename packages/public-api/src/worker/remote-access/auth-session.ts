export const REMOTE_SESSION_COOKIE_NAMES = new Set([
  'aglit_remote_session',
  'aglit_remote_session_token',
  'aglit_public_chat_session',
]);

export const extractCookieName = (setCookieValue: string): string | null => {
  const pair = setCookieValue.split(';', 1)[0] ?? '';
  const separatorIndex = pair.indexOf('=');
  if (separatorIndex <= 0) {
    return null;
  }
  const name = pair.slice(0, separatorIndex).trim();
  return name || null;
};

const normalizeHostname = (requestUrl: string): string | null => {
  try {
    const hostname = new URL(requestUrl).hostname.trim().toLowerCase();
    return hostname || null;
  } catch {
    return null;
  }
};

const isLocalHost = (hostname: string | null): boolean =>
  hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';

export const rewriteRemoteSessionSetCookie = (
  setCookieValue: string,
  requestUrl: string
): string => {
  const segments = setCookieValue.split(';').map(segment => segment.trim());
  const cookiePair = segments.shift() ?? '';
  const attributes = segments.filter(segment => {
    const separatorIndex = segment.indexOf('=');
    const name = (separatorIndex < 0 ? segment : segment.slice(0, separatorIndex)).toLowerCase();
    return name !== 'domain' && name !== 'path' && name !== 'samesite';
  });
  attributes.push('Path=/remote-access', 'SameSite=Strict');
  if (
    requestUrl.startsWith('https://') &&
    !attributes.some(attribute => attribute.toLowerCase() === 'secure')
  ) {
    attributes.push('Secure');
  }
  return [cookiePair, ...attributes].join('; ');
};

export const splitSetCookieHeaderValue = (setCookieValue: string): string[] => {
  const normalized = setCookieValue.trim();
  if (!normalized) {
    return [];
  }
  if (normalized.includes('\n')) {
    return normalized
      .replaceAll('\r', '')
      .split('\n')
      .map(value => value.trim())
      .filter(Boolean);
  }

  const cookies: string[] = [];
  let current = '';
  let inExpires = false;
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    current += char;
    if (!inExpires && normalized.slice(index, index + 8).toLowerCase() === 'expires=') {
      inExpires = true;
      continue;
    }
    if (inExpires && char === ';') {
      inExpires = false;
      continue;
    }
    if (!inExpires && char === ',') {
      const remaining = normalized.slice(index + 1).trimStart();
      const equalsIndex = remaining.indexOf('=');
      const delimiterIndexes = [remaining.indexOf(';'), remaining.indexOf(',')].filter(
        delimiterIndex => delimiterIndex >= 0
      );
      const nextDelimiterIndex =
        delimiterIndexes.length > 0 ? Math.min(...delimiterIndexes) : Infinity;
      if (equalsIndex > 0 && equalsIndex < nextDelimiterIndex) {
        const cookie = current.slice(0, -1).trim();
        if (cookie) {
          cookies.push(cookie);
        }
        current = '';
      }
    }
  }
  const tail = current.trim();
  if (tail) {
    cookies.push(tail);
  }
  return cookies;
};

export const normalizeRemoteSessionResponseCookies = (
  headers: Headers,
  requestUrl: string
): void => {
  const setCookieHeaders: string[] = [];
  headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') {
      setCookieHeaders.push(...splitSetCookieHeaderValue(value));
    }
  });
  if (setCookieHeaders.length === 0) {
    return;
  }
  headers.delete('set-cookie');
  for (const cookie of setCookieHeaders) {
    const cookieName = extractCookieName(cookie);
    headers.append(
      'set-cookie',
      cookieName && REMOTE_SESSION_COOKIE_NAMES.has(cookieName)
        ? rewriteRemoteSessionSetCookie(cookie, requestUrl)
        : cookie
    );
  }
};

export const clearRemoteSessionCookies = (headers: Headers, requestUrl: string): void => {
  const secureFlag = requestUrl.startsWith('https://') ? ' Secure;' : '';
  const hostname = normalizeHostname(requestUrl);
  const domainPart = hostname && !isLocalHost(hostname) ? ` Domain=${hostname};` : '';
  const paths = ['/', '/remote-access'];
  for (const cookieName of REMOTE_SESSION_COOKIE_NAMES) {
    for (const path of paths) {
      headers.append(
        'Set-Cookie',
        `${cookieName}=; Path=${path}; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=0`
      );
      if (domainPart) {
        headers.append(
          'Set-Cookie',
          `${cookieName}=;${domainPart} Path=${path}; HttpOnly;${secureFlag} SameSite=Strict; Max-Age=0`
        );
      }
    }
  }
};
