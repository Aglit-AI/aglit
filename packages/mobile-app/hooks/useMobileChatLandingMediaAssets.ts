import { useEffect, useMemo, useRef, useState } from 'react';

export function useMobileChatLandingMediaAssets(props: any) {
  const {
    personalization,
    suggestionItems,
    hasSession,
    rotateIntervalMs,
    previewImageHeaders,
    fetchChatPreviewDataUrl,
    resolveProtectedAssetCacheKey,
    isProtectedSessionAssetUrl,
    firstNonEmptyString,
  } = props;

  const [protectedAssetDataUrls, setProtectedAssetDataUrls] = useState<Record<string, string>>({});
  const [activeBackgroundIndex, setActiveBackgroundIndex] = useState(0);
  const [displayedPageBackgroundSource, setDisplayedPageBackgroundSource] = useState<any>(null);
  const [displayedPageBackgroundKey, setDisplayedPageBackgroundKey] = useState<string>('none');
  const protectedAssetFetchesRef = useRef<Set<string>>(new Set());

  const pageBackgrounds = useMemo(
    () =>
      (personalization?.backgrounds ?? []).filter((background: any) =>
        Boolean(
          firstNonEmptyString(
            background.assetUrl,
            background.thumbnailAssetUrl,
            background.originalPhotoAssetUrl
          )
        )
      ),
    [firstNonEmptyString, personalization?.backgrounds]
  );

  const activeBackground = pageBackgrounds[activeBackgroundIndex] ?? null;
  const activeBackgroundUrl =
    firstNonEmptyString(
      activeBackground?.assetUrl,
      activeBackground?.thumbnailAssetUrl,
      activeBackground?.originalPhotoAssetUrl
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
    for (const item of suggestionItems.slice(0, 2)) {
      add(item.backgroundImageUrl);
      add(item.thumbUrl);
      add(item.imageUrl);
      add(item.musicPreview?.albumArtUrl);
      if (urls.length >= 4) {
        break;
      }
    }

    return urls.slice(0, 4);
  }, [activeBackgroundUrl, isProtectedSessionAssetUrl, suggestionItems]);

  useEffect(() => {
    const pendingUrls = visibleProtectedAssetUrls.filter(url => {
      const cacheKey = resolveProtectedAssetCacheKey(url);
      if (!cacheKey) {
        return false;
      }
      return !protectedAssetDataUrls[cacheKey] && !protectedAssetFetchesRef.current.has(cacheKey);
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

  const resolvedPageBackground = useMemo(() => {
    if (!activeBackgroundUrl) {
      return { source: null, key: 'none' };
    }
    const cacheKey = resolveProtectedAssetCacheKey(activeBackgroundUrl);
    const decodedUrl = cacheKey ? protectedAssetDataUrls[cacheKey] : undefined;
    if (decodedUrl) {
      return {
        source: { uri: decodedUrl } as const,
        key: `decoded:${cacheKey ?? activeBackgroundUrl}`,
      };
    }
    if (!isProtectedSessionAssetUrl(activeBackgroundUrl)) {
      return {
        source: { uri: activeBackgroundUrl } as const,
        key: `plain:${activeBackgroundUrl}`,
      };
    }
    return {
      source: null,
      key: `pending:${cacheKey ?? activeBackgroundUrl}`,
    };
  }, [
    activeBackgroundUrl,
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

  return {
    pageBackgroundSource: displayedPageBackgroundSource,
    pageBackgroundKey: displayedPageBackgroundKey,
    renderableSuggestionItems,
  };
}
