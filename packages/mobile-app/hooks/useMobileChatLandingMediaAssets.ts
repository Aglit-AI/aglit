import { useEffect, useMemo, useRef, useState } from 'react';

import {
  buildGenerationPromptLabel,
  collectBackgroundSourceDescriptors,
} from '../components/home/homePersonalizationSourceDisplay';

type ExpoFileSystemLegacyModule = typeof import('expo-file-system/legacy');

const MOBILE_BACKGROUND_CACHE_DIR = 'mobile-chat-landing-backgrounds';
const SMALL_DATA_URL_THRESHOLD = 180_000;
const BACKGROUND_CACHE_EXTENSIONS = ['jpg', 'png', 'webp', 'heic', 'img'] as const;

let cachedExpoFileSystem: ExpoFileSystemLegacyModule | null | undefined;
let memoryProtectedAssetDataUrls: Record<string, string> = {};
let memoryCachedBackgroundFileUris: Record<string, string> = {};

const normalizeText = (value?: string | null): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized || undefined;
};

const BACKGROUND_STYLE_SIGNAL_PATTERN =
  /\b(anime|ghibli|cubist|picasso|graphic[- ]novel|comic|storybook|travel poster|paper[- ]cut|van[- ]gogh|watercolor|oil painting|pencil sketch|cyberpunk|neon|pixel[- ]art|cel[- ]shaded|caricature|poster|lantern|balloon|confetti|flower|flowers)\b/i;

const scoreBackgroundItem = (item: any): number => {
  const provider = normalizeText(item?.provider)?.toLowerCase();
  const toolName = normalizeText(item?.toolName)?.toLowerCase();
  const imageGenProvider = normalizeText(item?.imageGenProvider);
  const prompt = normalizeText(item?.prompt);

  let score = 0;
  if (item?.mediaType === 'video') {
    score += 14;
  }
  if (imageGenProvider) {
    score += 12;
  }
  if (provider && provider !== 'local') {
    score += 10;
  }
  if (toolName && toolName !== 'p1_file') {
    score += 8;
  }
  if (item?.source === 'generated') {
    score += 6;
  }
  if (prompt && BACKGROUND_STYLE_SIGNAL_PATTERN.test(prompt)) {
    score += 5;
  }
  if (normalizeText(item?.specialEventLabel)) {
    score += 2;
  }
  if (normalizeText(item?.locationLabel)) {
    score += 1;
  }
  if (
    (!provider || provider === 'local') &&
    (!toolName || toolName === 'p1_file') &&
    !imageGenProvider
  ) {
    score -= 8;
  }
  return score;
};

const createSeededRng = (seedInput: string): (() => number) => {
  let seed = 0;
  for (let index = 0; index < seedInput.length; index += 1) {
    seed = (seed * 31 + seedInput.charCodeAt(index)) >>> 0;
  }
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
};

const getExpoFileSystem = (): ExpoFileSystemLegacyModule | null => {
  if (cachedExpoFileSystem !== undefined) {
    return cachedExpoFileSystem;
  }
  try {
    cachedExpoFileSystem = require('expo-file-system/legacy') as ExpoFileSystemLegacyModule;
  } catch {
    cachedExpoFileSystem = null;
  }
  return cachedExpoFileSystem;
};

const parseDataUrl = (
  value: string
): {
  contentType: string;
  base64: string;
} | null => {
  const match = /^data:([^;]+);base64,(.+)$/s.exec(value);
  if (!match) {
    return null;
  }
  const [, contentType, base64] = match;
  if (!contentType || !base64) {
    return null;
  }
  return {
    contentType,
    base64,
  };
};

const extensionForContentType = (contentType: string): string => {
  switch (contentType.trim().toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/heic':
      return 'heic';
    default:
      return 'img';
  }
};

const sanitizeBackgroundCacheKey = (cacheKey: string): string =>
  cacheKey.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 160) || 'background';

const buildCachedBackgroundFileUri = (cacheKey: string, contentType: string): string | null => {
  const fileSystem = getExpoFileSystem();
  const cacheDirectory = fileSystem?.cacheDirectory;
  if (!fileSystem || !cacheDirectory) {
    return null;
  }
  const sanitizedKey = sanitizeBackgroundCacheKey(cacheKey);
  const extension = extensionForContentType(contentType);
  return `${cacheDirectory}${MOBILE_BACKGROUND_CACHE_DIR}/${sanitizedKey}.${extension}`;
};

const resolvePageBackgroundAssetUrl = (
  item: any,
  firstNonEmptyString: (...values: Array<string | null | undefined>) => string | undefined
): string | null => {
  if (item?.mediaType === 'video') {
    // Mobile home currently renders backgrounds with Image, so prefer a still asset for videos.
    return (
      firstNonEmptyString(item?.thumbnailAssetUrl, item?.originalPhotoAssetUrl, item?.assetUrl) ??
      null
    );
  }
  return (
    firstNonEmptyString(
      item?.assetUrl,
      item?.thumbnailAssetUrl,
      item?.originalPhotoAssetUrl,
      item?.assetUrl
    ) ?? null
  );
};

const buildBackgroundTitle = (item: any): string => {
  const specialEventLabel = normalizeText(item?.specialEventLabel);
  if (specialEventLabel) {
    return specialEventLabel;
  }
  const prompt = normalizeText(item?.prompt);
  if (prompt) {
    return prompt.split(/[.!?]/)[0]?.trim() || 'Background Remix';
  }
  return 'Background Remix';
};

export function useMobileChatLandingMediaAssets(props: any) {
  const {
    personalization,
    devicePhotos,
    suggestionItems,
    hasSession,
    rotateIntervalMs,
    previewImageHeaders,
    fetchChatPreviewDataUrl,
    resolveProtectedAssetCacheKey,
    isProtectedSessionAssetUrl,
    firstNonEmptyString,
  } = props;

  const [protectedAssetDataUrls, setProtectedAssetDataUrls] = useState<Record<string, string>>(
    memoryProtectedAssetDataUrls
  );
  const [cachedBackgroundFileUris, setCachedBackgroundFileUris] = useState<Record<string, string>>(
    memoryCachedBackgroundFileUris
  );
  const [activeBackgroundIndex, setActiveBackgroundIndex] = useState(0);
  const [displayedPageBackgroundSource, setDisplayedPageBackgroundSource] = useState<any>(null);
  const [displayedPageBackgroundKey, setDisplayedPageBackgroundKey] = useState<string>('none');
  const protectedAssetFetchesRef = useRef<Set<string>>(new Set());
  const protectedBackgroundFileWritesRef = useRef<Set<string>>(new Set());
  const backgroundDiskCacheChecksRef = useRef<Set<string>>(new Set());

  const pageBackgrounds = useMemo(() => {
    const personalizedBackgrounds = (
      (personalization?.backgrounds ?? []).filter((background: any) =>
        Boolean(
          firstNonEmptyString(
            background.assetUrl,
            background.thumbnailAssetUrl,
            background.originalPhotoAssetUrl
          )
        )
      ) as any[]
    )
      .filter(Boolean)
      .sort((left: any, right: any) => scoreBackgroundItem(right) - scoreBackgroundItem(left));

    if (personalizedBackgrounds.length > 0) {
      const transformed = personalizedBackgrounds.filter(item => scoreBackgroundItem(item) >= 10);
      const preferred =
        transformed.length >= 4
          ? transformed
          : transformed.length >= 2
            ? [
                ...transformed,
                ...personalizedBackgrounds.filter(item => !transformed.includes(item)).slice(0, 2),
              ]
            : personalizedBackgrounds;

      if (preferred.length <= 1) {
        return preferred;
      }

      const rng = createSeededRng(
        `${personalization?.updatedAt ?? 'backgrounds'}:${preferred
          .map(item => `${item?.assetUrl ?? ''}:${item?.filePath ?? ''}`)
          .join('|')}`
      );
      const shuffled = [...preferred];
      for (let index = shuffled.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(rng() * (index + 1));
        [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
      }
      return shuffled;
    }

    return [];
  }, [firstNonEmptyString, personalization?.backgrounds, personalization?.updatedAt]);

  const activeBackground = pageBackgrounds[activeBackgroundIndex] ?? null;
  const activeBackgroundUrl = resolvePageBackgroundAssetUrl(activeBackground, firstNonEmptyString);
  const activeBackgroundOriginalUrl =
    firstNonEmptyString(
      activeBackground?.originalPhotoAssetUrl,
      activeBackground?.originalPhotoFilePath
    ) ?? null;

  useEffect(() => {
    if (pageBackgrounds.length === 0) {
      setActiveBackgroundIndex(0);
      return;
    }
    setActiveBackgroundIndex(current => (current < pageBackgrounds.length ? current : 0));
  }, [pageBackgrounds.length]);

  useEffect(() => {
    if (pageBackgrounds.length <= 1 || !hasSession) {
      return;
    }
    const interval = setInterval(() => {
      setActiveBackgroundIndex(current => (current + 1) % pageBackgrounds.length);
    }, rotateIntervalMs);
    return () => clearInterval(interval);
  }, [hasSession, pageBackgrounds.length, rotateIntervalMs]);

  const visibleProtectedAssetUrls = useMemo(() => {
    const urls: string[] = [];
    const seen = new Set<string>();
    const add = (value?: string | null) => {
      if (!value || !isProtectedSessionAssetUrl(value) || seen.has(value)) {
        return;
      }
      seen.add(value);
      urls.push(value);
    };

    add(activeBackgroundUrl);
    add(activeBackgroundOriginalUrl);

    for (const item of suggestionItems.slice(0, 2)) {
      add(item.backgroundImageUrl);
      add(item.thumbUrl);
      add(item.imageUrl);
      add(item.musicPreview?.albumArtUrl);
      if (urls.length >= 5) {
        break;
      }
    }

    return urls.slice(0, 6);
  }, [
    activeBackgroundOriginalUrl,
    activeBackgroundUrl,
    isProtectedSessionAssetUrl,
    suggestionItems,
  ]);

  useEffect(() => {
    const pendingUrls = visibleProtectedAssetUrls.filter(url => {
      const cacheKey = resolveProtectedAssetCacheKey(url);
      if (!cacheKey) {
        return false;
      }
      return (
        !protectedAssetDataUrls[cacheKey] &&
        !memoryCachedBackgroundFileUris[cacheKey] &&
        !protectedAssetFetchesRef.current.has(cacheKey)
      );
    });
    if (pendingUrls.length === 0) {
      return;
    }

    for (const url of pendingUrls) {
      const cacheKey = resolveProtectedAssetCacheKey(url);
      if (!cacheKey) {
        continue;
      }
      protectedAssetFetchesRef.current.add(cacheKey);
      void fetchChatPreviewDataUrl(url)
        .then((dataUrl: string | null) => {
          if (!dataUrl) {
            return;
          }
          memoryProtectedAssetDataUrls = {
            ...memoryProtectedAssetDataUrls,
            [cacheKey]: dataUrl,
          };
          setProtectedAssetDataUrls(previous =>
            previous[cacheKey] === dataUrl ? previous : { ...previous, [cacheKey]: dataUrl }
          );
        })
        .finally(() => {
          protectedAssetFetchesRef.current.delete(cacheKey);
        });
    }
  }, [
    fetchChatPreviewDataUrl,
    protectedAssetDataUrls,
    resolveProtectedAssetCacheKey,
    visibleProtectedAssetUrls,
  ]);

  useEffect(() => {
    if (!activeBackgroundUrl || !isProtectedSessionAssetUrl(activeBackgroundUrl)) {
      return;
    }
    const cacheKey = resolveProtectedAssetCacheKey(activeBackgroundUrl);
    if (!cacheKey || cachedBackgroundFileUris[cacheKey]) {
      return;
    }
    if (backgroundDiskCacheChecksRef.current.has(cacheKey)) {
      return;
    }

    const fileSystem = getExpoFileSystem();
    const cacheDirectory = fileSystem?.cacheDirectory;
    if (!fileSystem || !cacheDirectory) {
      return;
    }

    backgroundDiskCacheChecksRef.current.add(cacheKey);
    const sanitizedKey = sanitizeBackgroundCacheKey(cacheKey);
    void (async () => {
      try {
        for (const extension of BACKGROUND_CACHE_EXTENSIONS) {
          const candidateUri = `${cacheDirectory}${MOBILE_BACKGROUND_CACHE_DIR}/${sanitizedKey}.${extension}`;
          const info = await fileSystem.getInfoAsync(candidateUri);
          if (info.exists) {
            memoryCachedBackgroundFileUris = {
              ...memoryCachedBackgroundFileUris,
              [cacheKey]: candidateUri,
            };
            setCachedBackgroundFileUris(previous =>
              previous[cacheKey] === candidateUri
                ? previous
                : { ...previous, [cacheKey]: candidateUri }
            );
            break;
          }
        }
      } catch (error) {
        console.warn('[mobile chat landing] Failed to hydrate cached background image', {
          cacheKey,
          error,
        });
      }
    })();
  }, [
    activeBackgroundUrl,
    cachedBackgroundFileUris,
    isProtectedSessionAssetUrl,
    resolveProtectedAssetCacheKey,
  ]);

  useEffect(() => {
    if (!activeBackgroundUrl || !isProtectedSessionAssetUrl(activeBackgroundUrl)) {
      return;
    }
    const cacheKey = resolveProtectedAssetCacheKey(activeBackgroundUrl);
    if (!cacheKey || cachedBackgroundFileUris[cacheKey]) {
      return;
    }
    const decodedUrl = protectedAssetDataUrls[cacheKey];
    if (!decodedUrl) {
      return;
    }
    const parsed = parseDataUrl(decodedUrl);
    if (!parsed) {
      return;
    }
    const nextFileUri = buildCachedBackgroundFileUri(cacheKey, parsed.contentType);
    const fileSystem = getExpoFileSystem();
    if (!nextFileUri || !fileSystem) {
      return;
    }
    if (protectedBackgroundFileWritesRef.current.has(cacheKey)) {
      return;
    }

    protectedBackgroundFileWritesRef.current.add(cacheKey);
    void (async () => {
      try {
        await fileSystem.makeDirectoryAsync(
          `${fileSystem.cacheDirectory}${MOBILE_BACKGROUND_CACHE_DIR}`,
          {
            intermediates: true,
          }
        );
        await fileSystem.writeAsStringAsync(nextFileUri, parsed.base64, {
          encoding: fileSystem.EncodingType.Base64,
        });
        memoryCachedBackgroundFileUris = {
          ...memoryCachedBackgroundFileUris,
          [cacheKey]: nextFileUri,
        };
        setCachedBackgroundFileUris(previous =>
          previous[cacheKey] === nextFileUri ? previous : { ...previous, [cacheKey]: nextFileUri }
        );
      } catch (error) {
        console.warn('[mobile chat landing] Failed to cache page background image', {
          cacheKey,
          error,
        });
      } finally {
        protectedBackgroundFileWritesRef.current.delete(cacheKey);
      }
    })();
  }, [
    activeBackgroundUrl,
    cachedBackgroundFileUris,
    isProtectedSessionAssetUrl,
    protectedAssetDataUrls,
    resolveProtectedAssetCacheKey,
  ]);

  const renderableSuggestionItems = useMemo(() => {
    const resolveDecodedAssetUrl = (value?: string | null): string | undefined => {
      if (!value) {
        return undefined;
      }
      const cacheKey = resolveProtectedAssetCacheKey(value);
      if (!cacheKey) {
        return value;
      }
      return protectedAssetDataUrls[cacheKey];
    };

    return suggestionItems.map((item: any) => ({
      ...item,
      imageUrl: resolveDecodedAssetUrl(item.imageUrl),
      backgroundImageUrl: resolveDecodedAssetUrl(item.backgroundImageUrl),
      thumbUrl: resolveDecodedAssetUrl(item.thumbUrl),
      ...(item.musicPreview
        ? {
            musicPreview: {
              ...item.musicPreview,
              albumArtUrl: resolveDecodedAssetUrl(item.musicPreview.albumArtUrl),
            },
          }
        : {}),
    }));
  }, [protectedAssetDataUrls, resolveProtectedAssetCacheKey, suggestionItems]);

  const resolveDecodedAssetUrl = (value?: string | null): string | undefined => {
    if (!value) {
      return undefined;
    }
    const cacheKey = resolveProtectedAssetCacheKey(value);
    if (!cacheKey) {
      return value;
    }
    return protectedAssetDataUrls[cacheKey];
  };

  const resolvedPageBackground = useMemo(() => {
    if (!activeBackgroundUrl) {
      return { source: null, key: 'none' };
    }
    if (isProtectedSessionAssetUrl(activeBackgroundUrl)) {
      const cacheKey = resolveProtectedAssetCacheKey(activeBackgroundUrl);
      const cachedFileUri = cacheKey ? cachedBackgroundFileUris[cacheKey] : undefined;
      if (cachedFileUri) {
        return {
          source: { uri: cachedFileUri } as const,
          key: `file:${cacheKey ?? activeBackgroundUrl}`,
        };
      }
      const decodedUrl = cacheKey ? protectedAssetDataUrls[cacheKey] : undefined;
      if (decodedUrl && decodedUrl.length <= SMALL_DATA_URL_THRESHOLD) {
        return {
          source: { uri: decodedUrl } as const,
          key: `decoded:${cacheKey ?? activeBackgroundUrl}`,
        };
      }
      if (decodedUrl && !getExpoFileSystem()) {
        return {
          source: { uri: decodedUrl } as const,
          key: `decoded-fallback:${cacheKey ?? activeBackgroundUrl}`,
        };
      }
      if (!decodedUrl) {
        return {
          source: null,
          key: `pending:${cacheKey ?? activeBackgroundUrl}`,
        };
      }
      return {
        source: null,
        key: `caching:${cacheKey ?? activeBackgroundUrl}`,
      };
    }
    const cacheKey = resolveProtectedAssetCacheKey(activeBackgroundUrl);
    const decodedUrl = cacheKey ? protectedAssetDataUrls[cacheKey] : undefined;
    if (decodedUrl) {
      return {
        source: { uri: decodedUrl } as const,
        key: `decoded:${cacheKey ?? activeBackgroundUrl}`,
      };
    }
    return {
      source: { uri: activeBackgroundUrl } as const,
      key: `plain:${activeBackgroundUrl}`,
    };
  }, [
    activeBackgroundUrl,
    cachedBackgroundFileUris,
    previewImageHeaders,
    isProtectedSessionAssetUrl,
    protectedAssetDataUrls,
    resolveProtectedAssetCacheKey,
  ]);

  useEffect(() => {
    if (!resolvedPageBackground.source) {
      if (!activeBackgroundUrl) {
        setDisplayedPageBackgroundSource(null);
        setDisplayedPageBackgroundKey('none');
      }
      return;
    }
    setDisplayedPageBackgroundSource((current: any) => {
      const nextUri = resolvedPageBackground.source?.uri ?? null;
      const currentUri =
        current && typeof current === 'object' && 'uri' in current ? (current.uri ?? null) : null;
      return currentUri === nextUri ? current : resolvedPageBackground.source;
    });
    setDisplayedPageBackgroundKey(current =>
      current === resolvedPageBackground.key ? current : resolvedPageBackground.key
    );
  }, [activeBackgroundUrl, resolvedPageBackground]);

  const isPageBackgroundLoading = Boolean(
    hasSession &&
    pageBackgrounds.length > 0 &&
    activeBackgroundUrl &&
    !displayedPageBackgroundSource
  );

  const activeBackgroundDetails = useMemo(() => {
    if (!activeBackground) {
      return null;
    }
    const sources = collectBackgroundSourceDescriptors(activeBackground);
    const primarySource = sources[0] ?? null;

    return {
      title: buildBackgroundTitle(activeBackground),
      prompt: normalizeText(activeBackground.prompt) ?? null,
      locationLabel: normalizeText(activeBackground.locationLabel) ?? null,
      specialEventLabel: normalizeText(activeBackground.specialEventLabel) ?? null,
      imageGenProvider: normalizeText(activeBackground.imageGenProvider) ?? null,
      sources,
      promptLabel: buildGenerationPromptLabel(primarySource),
      originalImageUrl: resolveDecodedAssetUrl(activeBackgroundOriginalUrl) ?? null,
      hasDetails: Boolean(
        normalizeText(activeBackground.prompt) ||
        normalizeText(activeBackground.locationLabel) ||
        normalizeText(activeBackground.specialEventLabel) ||
        normalizeText(activeBackground.imageGenProvider) ||
        sources.length > 0 ||
        activeBackgroundOriginalUrl
      ),
    };
  }, [
    activeBackground,
    activeBackgroundOriginalUrl,
    protectedAssetDataUrls,
    resolveProtectedAssetCacheKey,
  ]);

  return {
    pageBackgroundSource: displayedPageBackgroundSource,
    pageBackgroundKey: displayedPageBackgroundKey,
    isPageBackgroundLoading,
    activeBackgroundDetails,
    renderableSuggestionItems,
  };
}
