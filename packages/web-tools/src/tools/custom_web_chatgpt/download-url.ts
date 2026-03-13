type ImageCandidateLike = {
  src?: string;
  href?: string;
};

const ESTUARY_CONTENT_PATH = '/backend-api/estuary/content';
const FILE_DOWNLOAD_PATH = '/backend-api/files/download/';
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
const removeThumbnailMarker = (decodedId: string): string => decodedId.replace(/#thumbnail\b/i, '');

const hasSignedDownloadParams = (parsed: URL): boolean =>
  ['sig', 'ts', 'cid', 'v', 'p'].some(param => parsed.searchParams.has(param));

const normalizeEstuaryUrlForImageDownload = (url: string): string => {
  try {
    const parsed = new URL(url);
    if (!parsed.pathname.includes(ESTUARY_CONTENT_PATH)) return url;
    const idValue = parsed.searchParams.get('id');
    if (!idValue) return url;
    const decodedId = decodeEstuaryId(idValue);
    if (hasThumbnailMarker(decodedId)) return url;

    // Signed file_* estuary URLs (ts/sig/cid/...) can already be direct binaries.
    // Keep them untouched and let candidate ordering try safer variants as fallbacks.
    if (/^file_[^#]+$/i.test(decodedId) && hasSignedDownloadParams(parsed)) {
      return url;
    }

    // Unsiged estuary links without #thumbnail often resolve to metadata JSON.
    // Prefer an explicit thumbnail variant, but do not discard the original URL.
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

const isChatgptFileDownloadUrl = (url: string): boolean => {
  try {
    return new URL(url).pathname.includes(FILE_DOWNLOAD_PATH);
  } catch {
    return false;
  }
};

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
    if (isChatgptFileDownloadUrl(url)) return false;
    if (isEstuaryUrl(url)) return false;
    const pathLower = parsed.pathname.toLowerCase();
    return /\.(png|jpe?g|webp|gif|avif|bmp|tiff?)$/i.test(pathLower);
  } catch {
    return false;
  }
};

const isLikelyImageDownloadUrl = (url: string): boolean => {
  if (isTemplateImageUrl(url)) return false;
  if (isChatgptFileDownloadUrl(url)) return true;
  if (!isEstuaryUrl(url)) return true;
  try {
    const parsed = new URL(url);
    const idValue = parsed.searchParams.get('id');
    if (!idValue) return false;
    const decodedId = decodeEstuaryId(idValue);
    if (hasThumbnailMarker(decodedId)) return true;
    if (/^file_[^#]+$/i.test(decodedId) && hasSignedDownloadParams(parsed)) return true;
    return false;
  } catch {
    return false;
  }
};

const expandEstuaryDownloadVariants = (url: string): string[] => {
  if (!isEstuaryUrl(url)) return [url];
  try {
    const parsed = new URL(url);
    const idValue = parsed.searchParams.get('id');
    if (!idValue) return [url];
    const decodedId = decodeEstuaryId(idValue);
    const variants = [url];

    const normalized = normalizeEstuaryUrlForImageDownload(url);
    if (normalized !== url) variants.push(normalized);

    if (hasThumbnailMarker(decodedId)) {
      const strippedId = removeThumbnailMarker(decodedId);
      if (strippedId && strippedId !== decodedId) {
        variants.push(setEstuaryId(new URL(url), strippedId));
      }
    }

    return dedupe(variants);
  } catch {
    return [url];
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
    .flatMap(expandEstuaryDownloadVariants);

  const fallbacks = (params.imageUrls || [])
    .map(normalizeUrl)
    .filter((value): value is string => Boolean(value))
    .reverse()
    .flatMap(expandEstuaryDownloadVariants);

  const combined = dedupe([...primary, ...fallbacks]);
  if (!combined.length) return [];

  // Prefer ChatGPT's real download artifact first, then direct image URLs, then
  // fall back to estuary/display URLs if nothing better is available.
  const fileDownloads = combined.filter(isChatgptFileDownloadUrl);
  const direct = combined.filter(isLikelyDirectImageUrl);
  const nonEstuary = combined.filter(
    url => !isEstuaryUrl(url) && !isTemplateImageUrl(url) && !isChatgptFileDownloadUrl(url)
  );
  const estuary = combined.filter(url => isEstuaryUrl(url));
  const likely = combined.filter(isLikelyImageDownloadUrl);

  return dedupe([...fileDownloads, ...direct, ...nonEstuary, ...estuary, ...likely, ...combined]);
};

export const resolveChatgptDownloadUrl = (params: {
  candidate?: ImageCandidateLike;
  imageUrls?: string[];
}): string => {
  return resolveChatgptDownloadCandidates(params)[0] || '';
};

export { normalizeChatgptDownloadUrl };
