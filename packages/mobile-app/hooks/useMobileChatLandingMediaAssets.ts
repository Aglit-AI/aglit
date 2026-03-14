import { useEffect, useMemo, useRef, useState } from 'react';

import type { HomeMusicPersonalization } from '@aglit-ai/types';

import type { MobileChatLandingMusicPreview } from '../components/home/chatLandingSuggestions';

import {
  buildGenerationPromptLabel,
  collectBackgroundSourceDescriptors,
} from '../components/home/homePersonalizationSourceDisplay';

type ExpoFileSystemLegacyModule = typeof import('expo-file-system/legacy');

const MOBILE_BACKGROUND_CACHE_DIR = 'mobile-chat-landing-backgrounds';
const SMALL_DATA_URL_THRESHOLD = 180_000;
const CACHED_ASSET_EXTENSIONS = [
  'jpg',
  'png',
  'webp',
  'heic',
  'img',
  'mp4',
  'mov',
  'm4v',
  'mp3',
  'm4a',
  'wav',
  'aac',
  'ogg',
  'bin',
] as const;

let cachedExpoFileSystem: ExpoFileSystemLegacyModule | null | undefined;
let memoryProtectedAssetDataUrls: Record<string, string> = {};
let memoryCachedAssetFileUris: Record<string, string> = {};
let memoryHydratedAssetDiskChecks: Record<string, true> = {};

const normalizeText = (value?: string | null): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  return normalized || undefined;
};

const isTransformedBackgroundItem = (item: any): boolean => {
  const assetUrl = normalizeText(item?.assetUrl);
  const filePath = normalizeText(item?.filePath);
  const originalAssetUrl = normalizeText(item?.originalPhotoAssetUrl);
  const originalFilePath = normalizeText(item?.originalPhotoFilePath);
  const provider = normalizeText(item?.provider)?.toLowerCase();
  const toolName = normalizeText(item?.toolName)?.toLowerCase();
  const imageGenProvider = normalizeText(item?.imageGenProvider);
  const source = normalizeText(item?.source)?.toLowerCase();

  if (item?.mediaType === 'video') {
    return true;
  }
  if (!assetUrl) {
    return false;
  }
  if (
    (originalAssetUrl && assetUrl === originalAssetUrl) ||
    (originalFilePath && filePath && filePath === originalFilePath)
  ) {
    return false;
  }
  if (source === 'generated' || source === 'photo_edit') {
    return true;
  }
  if (imageGenProvider) {
    return true;
  }
  if (provider && provider !== 'local' && provider !== 'device-photo-library') {
    return true;
  }
  if (toolName && toolName !== 'p1_file') {
    return true;
  }
  return false;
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
    case 'video/mp4':
      return 'mp4';
    case 'video/quicktime':
      return 'mov';
    case 'video/x-m4v':
      return 'm4v';
    case 'audio/mpeg':
    case 'audio/mp3':
      return 'mp3';
    case 'audio/mp4':
    case 'audio/x-m4a':
      return 'm4a';
    case 'audio/wav':
    case 'audio/x-wav':
      return 'wav';
    case 'audio/aac':
      return 'aac';
    case 'audio/ogg':
      return 'ogg';
    default:
      return 'bin';
  }
};

const sanitizeBackgroundCacheKey = (cacheKey: string): string =>
  cacheKey.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 160) || 'background';

const buildCachedAssetFileUri = (cacheKey: string, contentType: string): string | null => {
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
    return null;
  }
  return firstNonEmptyString(item?.assetUrl) ?? null;
};

const resolvePageBackgroundVideoUrl = (
  item: any,
  firstNonEmptyString: (...values: Array<string | null | undefined>) => string | undefined
): string | null => {
  if (item?.mediaType !== 'video') {
    return null;
  }
  return firstNonEmptyString(item?.assetUrl, item?.filePath) ?? null;
};

const buildPrimaryMusicPreview = (
  tracks: readonly HomeMusicPersonalization[] | null | undefined,
  firstNonEmptyString: (...values: Array<string | null | undefined>) => string | undefined
): MobileChatLandingMusicPreview | null => {
  const normalizedTracks = buildMusicPreviews(tracks, firstNonEmptyString);
  for (const preview of normalizedTracks) {
    if (preview.audioUrl) {
      return preview;
    }
  }
  for (const preview of normalizedTracks) {
    if (preview.title || preview.albumArtUrl) {
      return preview;
    }
  }
  return null;
};

const buildMusicPreviews = (
  tracks: readonly HomeMusicPersonalization[] | null | undefined,
  firstNonEmptyString: (...values: Array<string | null | undefined>) => string | undefined
): MobileChatLandingMusicPreview[] => {
  return (tracks ?? []).map(track => {
    const audioUrl = firstNonEmptyString(
      track.assetUrl,
      track.filePath,
      track.originalAudioAssetUrl,
      track.originalAudioFilePath
    );
    const albumArtUrl = firstNonEmptyString(track.albumArtAssetUrl, track.albumArtUrl);
    const title = firstNonEmptyString(track.title, track.prompt, track.artist, 'Your soundtrack');
    return {
      title: title ?? 'Your soundtrack',
      prompt: firstNonEmptyString(track.prompt),
      artist: firstNonEmptyString(track.artist),
      audioUrl,
      albumArtUrl,
    };
  });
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
  const [cachedAssetFileUris, setCachedAssetFileUris] = useState<Record<string, string>>(
    memoryCachedAssetFileUris
  );
  const [hydratedAssetDiskChecks, setHydratedAssetDiskChecks] = useState<Record<string, true>>(
    memoryHydratedAssetDiskChecks
  );
  const [activeBackgroundIndex, setActiveBackgroundIndex] = useState(0);
  const [displayedPageBackgroundSource, setDisplayedPageBackgroundSource] = useState<any>(null);
  const [displayedPageBackgroundKey, setDisplayedPageBackgroundKey] = useState<string>('none');
  const [displayedPageBackgroundAssetKey, setDisplayedPageBackgroundAssetKey] =
    useState<string>('none');
  const protectedAssetFetchesRef = useRef<Set<string>>(new Set());
  const protectedAssetFileWritesRef = useRef<Set<string>>(new Set());
  const assetDiskCacheChecksRef = useRef<Set<string>>(new Set());

  const pageBackgrounds = useMemo(() => {
    const personalizedBackgrounds = (
      (personalization?.backgrounds ?? []).filter((background: any) =>
        Boolean(firstNonEmptyString(background.assetUrl))
      ) as any[]
    )
      .filter((background: any) => Boolean(background) && isTransformedBackgroundItem(background));

    if (personalizedBackgrounds.length > 0) {
      if (personalizedBackgrounds.length <= 1) {
        return personalizedBackgrounds;
      }

      const rng = createSeededRng(
        `${personalization?.updatedAt ?? 'backgrounds'}:${personalizedBackgrounds
          .map(item => `${item?.assetUrl ?? ''}:${item?.filePath ?? ''}`)
          .join('|')}`
      );
      const shuffled = [...personalizedBackgrounds];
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
  const activeBackgroundVideoUrl = resolvePageBackgroundVideoUrl(
    activeBackground,
    firstNonEmptyString
  );
  const activeBackgroundOriginalUrl =
    firstNonEmptyString(
      activeBackground?.originalPhotoAssetUrl,
      activeBackground?.originalPhotoFilePath
    ) ?? null;
  const primaryMusicPreview = useMemo(
    () => buildPrimaryMusicPreview(personalization?.music, firstNonEmptyString),
    [firstNonEmptyString, personalization?.music]
  );
  const musicPreviews = useMemo(
    () => buildMusicPreviews(personalization?.music, firstNonEmptyString),
    [firstNonEmptyString, personalization?.music]
  );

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

  useEffect(() => {
    if (!hasSession) {
      return;
    }
    console.log('[mobile chat landing] active background candidate', {
      activeBackgroundIndex,
      backgroundCount: pageBackgrounds.length,
      mediaType: activeBackground?.mediaType ?? null,
      assetUrl: normalizeText(activeBackground?.assetUrl) ?? null,
      thumbnailAssetUrl: normalizeText(activeBackground?.thumbnailAssetUrl) ?? null,
      originalPhotoAssetUrl: normalizeText(activeBackground?.originalPhotoAssetUrl) ?? null,
      resolvedImageUrl: activeBackgroundUrl,
      resolvedVideoUrl: activeBackgroundVideoUrl,
    });
  }, [
    activeBackground?.assetUrl,
    activeBackground?.mediaType,
    activeBackground?.originalPhotoAssetUrl,
    activeBackground?.thumbnailAssetUrl,
    activeBackgroundIndex,
    activeBackgroundUrl,
    activeBackgroundVideoUrl,
    hasSession,
    pageBackgrounds.length,
  ]);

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
    add(activeBackgroundVideoUrl);
    for (const preview of musicPreviews.slice(0, 4)) {
      add(preview.audioUrl);
      add(preview.albumArtUrl);
    }

    for (const item of suggestionItems.slice(0, 2)) {
      add(item.backgroundImageUrl);
      add(item.thumbUrl);
      add(item.imageUrl);
      add(item.musicPreview?.albumArtUrl);
      add(item.musicPreview?.audioUrl);
      if (urls.length >= 5) {
        break;
      }
    }

    return urls.slice(0, 6);
  }, [
    activeBackgroundOriginalUrl,
    activeBackgroundVideoUrl,
    activeBackgroundUrl,
    isProtectedSessionAssetUrl,
    musicPreviews,
    suggestionItems,
  ]);

  useEffect(() => {
    const fileSystem = getExpoFileSystem();
    const pendingUrls = visibleProtectedAssetUrls.filter(url => {
      const cacheKey = resolveProtectedAssetCacheKey(url);
      if (!cacheKey) {
        return false;
      }
      if (fileSystem && !hydratedAssetDiskChecks[cacheKey] && !memoryCachedAssetFileUris[cacheKey]) {
        return false;
      }
      return (
        !protectedAssetDataUrls[cacheKey] &&
        !memoryCachedAssetFileUris[cacheKey] &&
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
            console.warn('[mobile chat landing] protected asset returned empty preview payload', {
              cacheKey,
              url,
            });
            return;
          }
          console.log('[mobile chat landing] protected asset decoded', {
            cacheKey,
            dataUrlLength: dataUrl.length,
            isLargePayload: dataUrl.length > SMALL_DATA_URL_THRESHOLD,
            url,
          });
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
    hydratedAssetDiskChecks,
    protectedAssetDataUrls,
    resolveProtectedAssetCacheKey,
    visibleProtectedAssetUrls,
  ]);

  useEffect(() => {
    const fileSystem = getExpoFileSystem();
    const cacheDirectory = fileSystem?.cacheDirectory;
    if (!fileSystem || !cacheDirectory) {
      return;
    }

    const protectedVisibleUrls = visibleProtectedAssetUrls.filter(url =>
      isProtectedSessionAssetUrl(url)
    );
    if (protectedVisibleUrls.length === 0) {
      return;
    }

    for (const url of protectedVisibleUrls) {
      const cacheKey = resolveProtectedAssetCacheKey(url);
      if (!cacheKey || cachedAssetFileUris[cacheKey]) {
        continue;
      }
      if (assetDiskCacheChecksRef.current.has(cacheKey)) {
        continue;
      }
      assetDiskCacheChecksRef.current.add(cacheKey);
      const sanitizedKey = sanitizeBackgroundCacheKey(cacheKey);
      void (async () => {
        try {
          for (const extension of CACHED_ASSET_EXTENSIONS) {
            const candidateUri = `${cacheDirectory}${MOBILE_BACKGROUND_CACHE_DIR}/${sanitizedKey}.${extension}`;
            const info = await fileSystem.getInfoAsync(candidateUri);
            if (info.exists) {
              console.log('[mobile chat landing] hydrated cached session asset from disk', {
                cacheKey,
                candidateUri,
              });
              memoryCachedAssetFileUris = {
                ...memoryCachedAssetFileUris,
                [cacheKey]: candidateUri,
              };
              setCachedAssetFileUris(previous =>
                previous[cacheKey] === candidateUri
                  ? previous
                  : { ...previous, [cacheKey]: candidateUri }
              );
              break;
            }
          }
          memoryHydratedAssetDiskChecks = {
            ...memoryHydratedAssetDiskChecks,
            [cacheKey]: true,
          };
          setHydratedAssetDiskChecks(previous =>
            previous[cacheKey] ? previous : { ...previous, [cacheKey]: true }
          );
        } catch (error) {
          console.warn('[mobile chat landing] Failed to hydrate cached session asset', {
            cacheKey,
            error,
          });
          memoryHydratedAssetDiskChecks = {
            ...memoryHydratedAssetDiskChecks,
            [cacheKey]: true,
          };
          setHydratedAssetDiskChecks(previous =>
            previous[cacheKey] ? previous : { ...previous, [cacheKey]: true }
          );
        }
      })();
    }
  }, [
    cachedAssetFileUris,
    isProtectedSessionAssetUrl,
    resolveProtectedAssetCacheKey,
    visibleProtectedAssetUrls,
  ]);

  useEffect(() => {
    const fileSystem = getExpoFileSystem();
    if (!fileSystem) {
      return;
    }

    const pendingFileUrls = visibleProtectedAssetUrls.filter(url => {
      if (!isProtectedSessionAssetUrl(url)) {
        return false;
      }
      const cacheKey = resolveProtectedAssetCacheKey(url);
      if (!cacheKey || cachedAssetFileUris[cacheKey]) {
        return false;
      }
      return Boolean(protectedAssetDataUrls[cacheKey]);
    });
    if (pendingFileUrls.length === 0) {
      return;
    }

    for (const url of pendingFileUrls) {
      const cacheKey = resolveProtectedAssetCacheKey(url);
      if (!cacheKey || protectedAssetFileWritesRef.current.has(cacheKey)) {
        continue;
      }
      const decodedUrl = protectedAssetDataUrls[cacheKey];
      if (!decodedUrl) {
        continue;
      }
      const parsed = parseDataUrl(decodedUrl);
      if (!parsed) {
        continue;
      }
      const nextFileUri = buildCachedAssetFileUri(cacheKey, parsed.contentType);
      if (!nextFileUri) {
        continue;
      }

      protectedAssetFileWritesRef.current.add(cacheKey);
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
          console.log('[mobile chat landing] cached protected session asset to file', {
            cacheKey,
            contentType: parsed.contentType,
            nextFileUri,
          });
          memoryCachedAssetFileUris = {
            ...memoryCachedAssetFileUris,
            [cacheKey]: nextFileUri,
          };
          setCachedAssetFileUris(previous =>
            previous[cacheKey] === nextFileUri ? previous : { ...previous, [cacheKey]: nextFileUri }
          );
        } catch (error) {
          console.warn('[mobile chat landing] Failed to cache protected session asset', {
            cacheKey,
            error,
          });
        } finally {
          protectedAssetFileWritesRef.current.delete(cacheKey);
        }
      })();
    }
  }, [
    cachedAssetFileUris,
    isProtectedSessionAssetUrl,
    protectedAssetDataUrls,
    resolveProtectedAssetCacheKey,
    visibleProtectedAssetUrls,
  ]);

  const renderableSuggestionItems = useMemo(() => {
    const resolveRenderableAssetUrl = (value?: string | null): string | undefined => {
      if (!value) {
        return undefined;
      }
      const cacheKey = resolveProtectedAssetCacheKey(value);
      if (!cacheKey) {
        return value;
      }
      return cachedAssetFileUris[cacheKey] ?? protectedAssetDataUrls[cacheKey];
    };

    return suggestionItems.map((item: any) => ({
      ...item,
      imageUrl: resolveRenderableAssetUrl(item.imageUrl),
      backgroundImageUrl: resolveRenderableAssetUrl(item.backgroundImageUrl),
      thumbUrl: resolveRenderableAssetUrl(item.thumbUrl),
      ...(item.musicPreview
        ? {
            musicPreview: {
              ...item.musicPreview,
              audioUrl: resolveRenderableAssetUrl(item.musicPreview.audioUrl),
              albumArtUrl: resolveRenderableAssetUrl(item.musicPreview.albumArtUrl),
            },
          }
        : {}),
    }));
  }, [cachedAssetFileUris, protectedAssetDataUrls, resolveProtectedAssetCacheKey, suggestionItems]);

  const resolveRenderableAssetUrl = (value?: string | null): string | undefined => {
    if (!value) {
      return undefined;
    }
    const cacheKey = resolveProtectedAssetCacheKey(value);
    if (!cacheKey) {
      return value;
    }
    return cachedAssetFileUris[cacheKey] ?? protectedAssetDataUrls[cacheKey];
  };

  const resolvedPageBackground = useMemo(() => {
    if (!activeBackgroundUrl) {
      return { source: null, key: 'none', assetKey: 'none' };
    }
    const assetCacheKey = resolveProtectedAssetCacheKey(activeBackgroundUrl);
    const stableAssetKey = `asset:${assetCacheKey ?? activeBackgroundUrl}`;
    if (isProtectedSessionAssetUrl(activeBackgroundUrl)) {
      const cachedFileUri = assetCacheKey ? cachedAssetFileUris[assetCacheKey] : undefined;
      if (cachedFileUri) {
        return {
          source: { uri: cachedFileUri } as const,
          key: stableAssetKey,
          assetKey: stableAssetKey,
        };
      }
      const decodedUrl = assetCacheKey ? protectedAssetDataUrls[assetCacheKey] : undefined;
      if (decodedUrl && decodedUrl.length <= SMALL_DATA_URL_THRESHOLD) {
        return {
          source: { uri: decodedUrl } as const,
          key: stableAssetKey,
          assetKey: stableAssetKey,
        };
      }
      if (decodedUrl && !getExpoFileSystem()) {
        return {
          source: { uri: decodedUrl } as const,
          key: stableAssetKey,
          assetKey: stableAssetKey,
        };
      }
      if (!decodedUrl) {
        return {
          source: null,
          key: stableAssetKey,
          assetKey: stableAssetKey,
        };
      }
      return {
        source: null,
        key: stableAssetKey,
        assetKey: stableAssetKey,
      };
    }
    const decodedUrl = assetCacheKey ? protectedAssetDataUrls[assetCacheKey] : undefined;
    if (decodedUrl) {
      return {
        source: { uri: decodedUrl } as const,
        key: stableAssetKey,
        assetKey: stableAssetKey,
      };
    }
    return {
      source: { uri: activeBackgroundUrl } as const,
      key: stableAssetKey,
      assetKey: stableAssetKey,
    };
  }, [
    activeBackgroundUrl,
    cachedAssetFileUris,
    previewImageHeaders,
    isProtectedSessionAssetUrl,
    protectedAssetDataUrls,
    resolveProtectedAssetCacheKey,
  ]);

  const pageBackgroundVideoUri = useMemo(() => {
    if (!activeBackgroundVideoUrl) {
      return null;
    }
    if (!isProtectedSessionAssetUrl(activeBackgroundVideoUrl)) {
      return activeBackgroundVideoUrl;
    }
    const cacheKey = resolveProtectedAssetCacheKey(activeBackgroundVideoUrl);
    if (!cacheKey) {
      return null;
    }
    return cachedAssetFileUris[cacheKey] ?? null;
  }, [
    activeBackgroundVideoUrl,
    cachedAssetFileUris,
    isProtectedSessionAssetUrl,
    resolveProtectedAssetCacheKey,
  ]);

  useEffect(() => {
    if (!hasSession) {
      return;
    }
    console.log('[mobile chat landing] resolved background media state', {
      mediaType: activeBackground?.mediaType ?? null,
      activeBackgroundUrl,
      activeBackgroundVideoUrl,
      pageBackgroundKey: resolvedPageBackground.key,
      hasResolvedImageSource: Boolean(resolvedPageBackground.source),
      pageBackgroundVideoUri,
      isPageBackgroundLoading:
        hasSession &&
        pageBackgrounds.length > 0 &&
        Boolean(activeBackgroundUrl) &&
        !displayedPageBackgroundSource,
    });
  }, [
    activeBackground?.mediaType,
    activeBackgroundUrl,
    activeBackgroundVideoUrl,
    displayedPageBackgroundSource,
    hasSession,
    pageBackgroundVideoUri,
    pageBackgrounds.length,
    resolvedPageBackground.key,
    resolvedPageBackground.source,
  ]);

  useEffect(() => {
    if (!activeBackgroundUrl) {
      setDisplayedPageBackgroundSource(null);
      setDisplayedPageBackgroundKey('none');
      setDisplayedPageBackgroundAssetKey('none');
      return;
    }
    if (!resolvedPageBackground.source) {
      return;
    }
    if (
      displayedPageBackgroundAssetKey === resolvedPageBackground.assetKey &&
      displayedPageBackgroundSource
    ) {
      return;
    }
    setDisplayedPageBackgroundSource(resolvedPageBackground.source);
    setDisplayedPageBackgroundKey(resolvedPageBackground.key);
    setDisplayedPageBackgroundAssetKey(resolvedPageBackground.assetKey);
  }, [
    activeBackgroundUrl,
    displayedPageBackgroundAssetKey,
    displayedPageBackgroundSource,
    resolvedPageBackground,
  ]);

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
      originalImageUrl: resolveRenderableAssetUrl(activeBackgroundOriginalUrl) ?? null,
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
    cachedAssetFileUris,
    protectedAssetDataUrls,
    resolveProtectedAssetCacheKey,
  ]);

  const renderablePrimaryMusicPreview = useMemo<MobileChatLandingMusicPreview | null>(() => {
    if (!primaryMusicPreview) {
      return null;
    }
    return {
      ...primaryMusicPreview,
      audioUrl: resolveRenderableAssetUrl(primaryMusicPreview.audioUrl),
      albumArtUrl: resolveRenderableAssetUrl(primaryMusicPreview.albumArtUrl),
    };
  }, [primaryMusicPreview, cachedAssetFileUris, protectedAssetDataUrls]);

  const renderableMusicPreviews = useMemo<MobileChatLandingMusicPreview[]>(
    () =>
      musicPreviews.map(preview => ({
        ...preview,
        audioUrl: resolveRenderableAssetUrl(preview.audioUrl),
        albumArtUrl: resolveRenderableAssetUrl(preview.albumArtUrl),
      })),
    [musicPreviews, cachedAssetFileUris, protectedAssetDataUrls]
  );

  return {
    pageBackgroundSource: displayedPageBackgroundSource,
    pageBackgroundKey: displayedPageBackgroundKey,
    pageBackgroundMediaType: activeBackground?.mediaType ?? null,
    pageBackgroundVideoUri,
    isPageBackgroundLoading,
    activeBackgroundDetails,
    primaryMusicPreview: renderablePrimaryMusicPreview,
    musicPreviews: renderableMusicPreviews,
    renderableSuggestionItems,
  };
}
