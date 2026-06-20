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
    return shouldDropStringValue(key, value, parentImageLike) ? undefined : value;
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
    const normalizedKey = entryKey.replace(/[_-]/g, '').toLowerCase();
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
