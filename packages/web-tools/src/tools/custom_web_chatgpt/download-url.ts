type ImageCandidateLike = {
  src?: string;
  href?: string;
};

const ESTUARY_CONTENT_PATH = '/backend-api/estuary/content';
const TEMPLATE_HOST = 'persistent.oaistatic.com';

const normalizeUrl = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
};

const isTemplateImageUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.hostname === TEMPLATE_HOST && parsed.pathname.startsWith('/images-app/');
  } catch {
    return false;
  }
};

const setEstuaryId = (parsed: URL, nextDecodedId: string): string => {
  parsed.searchParams.set('id', nextDecodedId);
  return parsed.toString();
};

const decodeEstuaryId = (idValue: string): string => {
  try {
    return decodeURIComponent(idValue);
  } catch {
    return idValue;
  }
};

const hasThumbnailMarker = (decodedId: string): boolean => /#thumbnail\b/i.test(decodedId);

const normalizeEstuaryUrlForImageDownload = (url: string): string => {
  try {
    const parsed = new URL(url);
    if (!parsed.pathname.includes(ESTUARY_CONTENT_PATH)) return url;
    const idValue = parsed.searchParams.get('id');
    if (!idValue) return url;
    const decodedId = decodeEstuaryId(idValue);
    if (hasThumbnailMarker(decodedId)) return url;

    // ChatGPT estuary links without #thumbnail often resolve to metadata JSON.
    // Prefer the explicit thumbnail variant for binary image downloads.
    if (/#file_[^#]+$/i.test(decodedId) || /^file_[^#]+$/i.test(decodedId)) {
      return setEstuaryId(parsed, `${decodedId}#thumbnail`);
    }
    return url;
  } catch {
    return url;
  }
};

const normalizeChatgptDownloadUrl = (url: string): string =>
  normalizeEstuaryUrlForImageDownload(url);

const isEstuaryUrl = (url: string): boolean => {
  try {
    return new URL(url).pathname.includes(ESTUARY_CONTENT_PATH);
  } catch {
    return false;
  }
};

const isLikelyDirectImageUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    if (isTemplateImageUrl(url)) return false;
    if (isEstuaryUrl(url)) return false;
    const pathLower = parsed.pathname.toLowerCase();
    return /\.(png|jpe?g|webp|gif|avif|bmp|tiff?)$/i.test(pathLower);
  } catch {
    return false;
  }
};

const isLikelyImageDownloadUrl = (url: string): boolean => {
  if (isTemplateImageUrl(url)) return false;
  if (!isEstuaryUrl(url)) return true;
  try {
    const parsed = new URL(url);
    const idValue = parsed.searchParams.get('id');
    if (!idValue) return false;
    return hasThumbnailMarker(decodeEstuaryId(idValue));
  } catch {
    return false;
  }
};

const dedupe = (urls: string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const url of urls) {
    if (seen.has(url)) continue;
    seen.add(url);
    result.push(url);
  }
  return result;
};

export const resolveChatgptDownloadCandidates = (params: {
  candidate?: ImageCandidateLike;
  imageUrls?: string[];
}): string[] => {
  const primary = [params.candidate?.src, params.candidate?.href]
    .map(normalizeUrl)
    .filter((value): value is string => Boolean(value))
    .map(normalizeChatgptDownloadUrl);

  const fallbacks = (params.imageUrls || [])
    .map(normalizeUrl)
    .filter((value): value is string => Boolean(value))
    .reverse()
    .map(normalizeChatgptDownloadUrl);

  const combined = dedupe([...primary, ...fallbacks]);
  if (!combined.length) return [];

  // Prefer direct image URLs (usually binary image content) before estuary endpoints,
  // then fall back to any URL that still looks image-downloadable.
  const direct = combined.filter(isLikelyDirectImageUrl);
  const nonEstuary = combined.filter(url => !isEstuaryUrl(url) && !isTemplateImageUrl(url));
  const estuary = combined.filter(url => isEstuaryUrl(url));
  const likely = combined.filter(isLikelyImageDownloadUrl);

  return dedupe([...direct, ...nonEstuary, ...estuary, ...likely, ...combined]);
};

export const resolveChatgptDownloadUrl = (params: {
  candidate?: ImageCandidateLike;
  imageUrls?: string[];
}): string => {
  return resolveChatgptDownloadCandidates(params)[0] || '';
};

export { normalizeChatgptDownloadUrl };
