import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import type { HomeBackgroundPersonalization } from '@aglit-ai/types';
import Constants from 'expo-constants';

type MediaLibraryModule = typeof import('expo-media-library');

const INITIAL_DEVICE_PHOTO_FETCH_SIZE = 72;
const INITIAL_DEVICE_PHOTO_SAMPLE_SIZE = 18;
const DEVICE_PHOTO_FETCH_SIZE = 48;
const DEVICE_PHOTO_SAMPLE_SIZE = 12;
const MAX_INITIAL_SCAN_PAGES = 6;

const hasIosPhotoUsageDescription = (): boolean => {
  const infoPlist = (Constants.expoConfig?.ios?.infoPlist as Record<string, unknown> | undefined) || {};
  const usageDescription = infoPlist.NSPhotoLibraryUsageDescription;
  return typeof usageDescription === 'string' && usageDescription.trim().length > 0;
};

const AUTOLOAD_DEVICE_PHOTOS =
  Platform.OS === 'android' || (Platform.OS === 'ios' && hasIosPhotoUsageDescription());

let cachedMediaLibrary: MediaLibraryModule | null | undefined;

const getMediaLibrary = (): MediaLibraryModule | null => {
  if (cachedMediaLibrary !== undefined) {
    return cachedMediaLibrary;
  }
  try {
    cachedMediaLibrary = require('expo-media-library') as MediaLibraryModule;
  } catch {
    cachedMediaLibrary = null;
  }
  return cachedMediaLibrary;
};

const toDevicePhotoSuggestion = (asset: {
  id?: string;
  uri?: string | null;
}): HomeBackgroundPersonalization | null => {
  const assetUrl = asset.uri?.trim();
  const assetId = typeof asset.id === 'string' ? asset.id.trim() : '';
  if (!assetUrl || !assetId) {
    return null;
  }

  return {
    mediaType: 'image',
    filePath: assetId,
    assetUrl,
    thumbnailAssetUrl: assetUrl,
    originalPhotoAssetUrl: assetUrl,
    originalPhotoFilePath: assetId,
    provider: 'device-photo-library',
  };
};

const mergeUniquePhotos = (
  previous: readonly HomeBackgroundPersonalization[],
  next: readonly HomeBackgroundPersonalization[]
): HomeBackgroundPersonalization[] => {
  const merged = new Map<string, HomeBackgroundPersonalization>();
  for (const photo of [...previous, ...next]) {
    const key = photo.filePath?.trim() || photo.assetUrl?.trim();
    if (!key || merged.has(key)) {
      continue;
    }
    merged.set(key, photo);
  }
  return Array.from(merged.values());
};

const shuffle = <T,>(items: readonly T[]): T[] => {
  const next = [...items];
  for (let index = next.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
  }
  return next;
};

const hasPhotoPermission = (permission: any): boolean =>
  permission?.granted === true || permission?.accessPrivileges === 'limited';

const canUseMediaLibrary = (): boolean =>
  (() => {
    const mediaLibrary = getMediaLibrary();
    return Boolean(
      mediaLibrary &&
      typeof mediaLibrary.isAvailableAsync === 'function' &&
      typeof mediaLibrary.getPermissionsAsync === 'function' &&
      typeof mediaLibrary.requestPermissionsAsync === 'function' &&
      typeof mediaLibrary.getAssetsAsync === 'function'
    );
  })();

export const useMobilePhotoSuggestionLibrary = ({ enabled }: { enabled: boolean }) => {
  const [photos, setPhotos] = useState<HomeBackgroundPersonalization[]>([]);
  const loadingRef = useRef(false);
  const endCursorRef = useRef<string | null>(null);
  const hasNextPageRef = useRef(true);

  const loadMorePhotos = useCallback(
    async (options?: { reset?: boolean }): Promise<HomeBackgroundPersonalization[]> => {
      // Do not touch the native photo library automatically. Some installed dev clients
      // are still missing the iOS usage description, and any access crashes the app.
      if (!enabled || !AUTOLOAD_DEVICE_PHOTOS || loadingRef.current) {
        return [];
      }
      if (!options?.reset && !hasNextPageRef.current) {
        return [];
      }

      loadingRef.current = true;
      try {
        const mediaLibrary = getMediaLibrary();
        if (!mediaLibrary || !canUseMediaLibrary()) {
          return [];
        }
        if (!(await mediaLibrary.isAvailableAsync())) {
          return [];
        }

        let permission = await mediaLibrary.getPermissionsAsync(false, ['photo']);
        if (!hasPhotoPermission(permission)) {
          if (!permission.canAskAgain) {
            return [];
          }
          permission = await mediaLibrary.requestPermissionsAsync(false, ['photo']);
        }
        if (!hasPhotoPermission(permission)) {
          return [];
        }

        if (options?.reset) {
          endCursorRef.current = null;
          hasNextPageRef.current = true;
        }

        if (options?.reset) {
          let scanCursor: string | undefined;
          let hasNextPage = true;
          const scanCandidates: HomeBackgroundPersonalization[] = [];
          let pageCount = 0;

          while (hasNextPage && pageCount < MAX_INITIAL_SCAN_PAGES) {
            const page = await mediaLibrary.getAssetsAsync({
              first: INITIAL_DEVICE_PHOTO_FETCH_SIZE,
              after: scanCursor,
              mediaType: mediaLibrary.MediaType.photo,
              sortBy: [[mediaLibrary.SortBy.creationTime, false]],
            });
            const pagePhotos = page.assets
              .map(toDevicePhotoSuggestion)
              .filter((photo): photo is HomeBackgroundPersonalization => photo !== null);
            scanCandidates.push(...pagePhotos);
            scanCursor = page.endCursor || undefined;
            hasNextPage = page.hasNextPage;
            pageCount += 1;
            if (!scanCursor) {
              break;
            }
          }

          const sampled = shuffle(mergeUniquePhotos([], scanCandidates)).slice(
            0,
            INITIAL_DEVICE_PHOTO_SAMPLE_SIZE
          );
          endCursorRef.current = scanCursor ?? null;
          hasNextPageRef.current = hasNextPage;
          setPhotos(mergeUniquePhotos([], sampled));
          return sampled;
        }

        const page = await mediaLibrary.getAssetsAsync({
          first: DEVICE_PHOTO_FETCH_SIZE,
          after: endCursorRef.current ?? undefined,
          mediaType: mediaLibrary.MediaType.photo,
          sortBy: [[mediaLibrary.SortBy.creationTime, false]],
        });
        const nextPhotos = shuffle(
          page.assets
            .map(toDevicePhotoSuggestion)
            .filter((photo): photo is HomeBackgroundPersonalization => photo !== null)
        ).slice(0, DEVICE_PHOTO_SAMPLE_SIZE);

        endCursorRef.current = page.endCursor || null;
        hasNextPageRef.current = page.hasNextPage;
        setPhotos(previous => mergeUniquePhotos(previous, nextPhotos));
        return nextPhotos;
      } catch (error) {
        console.warn('[mobile chat landing] Failed to load device photos', error);
        return [];
      } finally {
        loadingRef.current = false;
      }
    },
    [enabled]
  );

  useEffect(() => {
    if (!enabled || !AUTOLOAD_DEVICE_PHOTOS) {
      setPhotos([]);
      endCursorRef.current = null;
      hasNextPageRef.current = true;
      return;
    }
    const timer = setTimeout(() => {
      void loadMorePhotos({ reset: true });
    }, 1200);
    return () => clearTimeout(timer);
  }, [enabled, loadMorePhotos]);

  return {
    photos,
    loadMorePhotos,
  };
};
