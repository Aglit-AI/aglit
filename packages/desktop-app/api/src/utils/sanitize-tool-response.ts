const INLINE_MEDIA_TEXT_LIMIT = 2_048;

const INLINE_MEDIA_DATA_KEYS = new Set([
  'base64',
  'base64data',
  'data',
  'image',
  'imagebase64',
  'imagedata',
  'screenshot',
  'screenshotbase64',
  'screenshotdata',
  'capture',
  'capturebase64',
  'capturedata',
]);

const IMAGE_LIKE_VALUE_KEYS = new Set(['base64', 'data', 'content', 'image', 'screenshot', 'text']);

const REDACTED_VALUE = '[REDACTED]';

const SENSITIVE_VALUE_KEYS = new Set([
  'accesstoken',
  'apikey',
  'assertion',
  'auth',
  'authorization',
  'authtoken',
  'bearertoken',
  'clientsecret',
  'cookie',
  'credential',
  'credentials',
  'idtoken',
  'otp',
  'passcode',
  'passwd',
  'password',
  'privatekey',
  'refreshtoken',
  'secret',
  'setcookie',
  'token',
  'verificationcode',
]);

const SENSITIVE_URL_QUERY_KEYS = new Set([
  'access_token',
  'api_key',
  'assertion',
  'auth',
  'authorization',
  'client_secret',
  'code',
  'consent_challenge',
  'credential',
  'dsh',
  'id_token',
  'key',
  'oauth_token',
  'otp',
  'part',
  'passcode',
  'password',
  'rart',
  'refresh_token',
  'samlresponse',
  'secret',
  'state',
  'ticket',
  'token',
  'verification_code',
]);

const URL_CANDIDATE_PATTERN = /\bhttps?:\/\/[^\s<>{}\[\]"']+/gi;
const SENSITIVE_URL_QUERY_KEY_PATTERN = Array.from(SENSITIVE_URL_QUERY_KEYS)
  .sort((left, right) => right.length - left.length)
  .map(key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
const SENSITIVE_QUERY_VALUE_PATTERN = new RegExp(
  `([?&](?:${SENSITIVE_URL_QUERY_KEY_PATTERN})=)([^&#\\s]+)`,
  'gi'
);
const SENSITIVE_TEXT_KEY_PATTERN =
  '(?:access[_-]?token|api[_-]?key|client[_-]?secret|credential|id[_-]?token|otp|passcode|passwd|password|private[_-]?key|refresh[_-]?token|secret|token|verification[_-]?code)';
const SENSITIVE_JSON_KEY_PATTERN = `(?:authorization|${SENSITIVE_TEXT_KEY_PATTERN.slice(3, -1)})`;

const normalizeKey = (value: string): string => value.replace(/[^a-z0-9]/gi, '').toLowerCase();

const sanitizeUrl = (rawValue: string): string => {
  try {
    const url = new URL(rawValue);
    if (url.password) {
      url.password = REDACTED_VALUE;
    }
    for (const [key, value] of Array.from(url.searchParams.entries())) {
      if (SENSITIVE_URL_QUERY_KEYS.has(key.toLowerCase())) {
        url.searchParams.set(key, REDACTED_VALUE);
        continue;
      }
      if (/^https?:\/\//i.test(value)) {
        url.searchParams.set(key, sanitizeUrl(value));
      }
    }
    return url.toString();
  } catch {
    return rawValue;
  }
};

const sanitizeSensitiveInputJson = (value: string): string => {
  if (!value.includes('sensitive_text')) {
    return value;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === 'object') {
      return JSON.stringify(sanitizeInlineToolMedia(parsed));
    }
  } catch {
    return value;
  }
  return value;
};

const sanitizeSensitiveText = (value: string): string =>
  sanitizeSensitiveInputJson(value)
    .replace(URL_CANDIDATE_PATTERN, candidate => sanitizeUrl(candidate))
    .replace(SENSITIVE_QUERY_VALUE_PATTERN, `$1${encodeURIComponent(REDACTED_VALUE)}`)
    .replace(
      /(Authorization\s*[:=]\s*)(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi,
      `$1$2 ${REDACTED_VALUE}`
    )
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${REDACTED_VALUE}`)
    .replace(
      new RegExp(`("${SENSITIVE_JSON_KEY_PATTERN}"\\s*:\\s*")[^"]*(")`, 'gi'),
      `$1${REDACTED_VALUE}$2`
    )
    .replace(/(\bauthorization\b\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, `$1${REDACTED_VALUE}`)
    .replace(
      new RegExp(
        `(\\b${SENSITIVE_TEXT_KEY_PATTERN}\\b\\s*=\\s*)(?:"[^"]*"|'[^']*'|[^\\s,;]+)`,
        'gi'
      ),
      `$1${REDACTED_VALUE}`
    )
    .replace(
      new RegExp(`(\\b${SENSITIVE_TEXT_KEY_PATTERN}\\b\\s*:\\s*)([^\\s,;]+)`, 'gi'),
      `$1${REDACTED_VALUE}`
    )
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, REDACTED_VALUE)
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/g, REDACTED_VALUE);

const isInlineDataUrl = (value: string): boolean => /^data:[^;,]+;base64,/i.test(value.trim());

const isLikelyLargeBase64String = (value: string): boolean => {
  const trimmed = value.trim();
  return (
    trimmed.length > INLINE_MEDIA_TEXT_LIMIT &&
    trimmed.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)
  );
};

const isImageLikeObject = (value: Record<string, unknown>): boolean => {
  const type = typeof value.type === 'string' ? value.type.toLowerCase() : '';
  const mimeType = typeof value.mimeType === 'string' ? value.mimeType.toLowerCase() : '';
  const contentType = typeof value.contentType === 'string' ? value.contentType.toLowerCase() : '';
  return (
    type === 'image' ||
    type === 'screenshot' ||
    type === 'capture' ||
    type === 'local_image' ||
    mimeType.startsWith('image/') ||
    contentType.startsWith('image/')
  );
};

const shouldDropStringValue = (
  key: string | undefined,
  value: string,
  parentImageLike: boolean
): boolean => {
  if (isInlineDataUrl(value)) {
    return true;
  }
  if (!isLikelyLargeBase64String(value)) {
    return false;
  }
  const normalizedKey = (key ?? '').replace(/[_-]/g, '').toLowerCase();
  return INLINE_MEDIA_DATA_KEYS.has(normalizedKey) || parentImageLike;
};

const sanitizeInlineToolMedia = (
  value: unknown,
  key?: string,
  depth = 0,
  parentImageLike = false
): unknown => {
  if (typeof value === 'string') {
    return shouldDropStringValue(key, value, parentImageLike)
      ? undefined
      : sanitizeSensitiveText(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (depth > 16) {
    return value;
  }
  if (Array.isArray(value)) {
    const next = value
      .map(item => sanitizeInlineToolMedia(item, key, depth + 1, parentImageLike))
      .filter(item => typeof item !== 'undefined');
    return next;
  }
  if (value instanceof Date) {
    return value;
  }

  const record = value as Record<string, unknown>;
  const currentImageLike = parentImageLike || isImageLikeObject(record);
  const next: Record<string, unknown> = {};
  for (const [entryKey, entryValue] of Object.entries(record)) {
    const normalizedKey = normalizeKey(entryKey);
    if (
      SENSITIVE_VALUE_KEYS.has(normalizedKey) ||
      (record.sensitive_text === true && normalizedKey === 'text')
    ) {
      next[entryKey] = REDACTED_VALUE;
      continue;
    }
    const childParentImageLike = currentImageLike && IMAGE_LIKE_VALUE_KEYS.has(normalizedKey);
    const sanitized = sanitizeInlineToolMedia(
      entryValue,
      entryKey,
      depth + 1,
      childParentImageLike
    );
    if (typeof sanitized === 'undefined') {
      continue;
    }
    next[entryKey] = sanitized;
  }
  return next;
};

export const sanitizeToolResponseForStorage = <T>(value: T): T =>
  sanitizeInlineToolMedia(value) as T;
