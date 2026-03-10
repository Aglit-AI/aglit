import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import type { HomeBackgroundPersonalization } from '@aglit-ai/types';

type MediaLibraryModule = typeof import('expo-media-library');

const INITIAL_DEVICE_PHOTO_BATCH_SIZE = 6;
const DEVICE_PHOTO_BATCH_SIZE = 4;
const AUTOLOAD_DEVICE_PHOTOS = Platform.OS === 'android';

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

        const page = await mediaLibrary.getAssetsAsync({
          first: options?.reset ? INITIAL_DEVICE_PHOTO_BATCH_SIZE : DEVICE_PHOTO_BATCH_SIZE,
          after: options?.reset ? undefined : (endCursorRef.current ?? undefined),
          mediaType: mediaLibrary.MediaType.photo,
          sortBy: [[mediaLibrary.SortBy.creationTime, false]],
        });
        const nextPhotos = page.assets
          .map(toDevicePhotoSuggestion)
          .filter((photo): photo is HomeBackgroundPersonalization => photo !== null);

        endCursorRef.current = page.endCursor || null;
        hasNextPageRef.current = page.hasNextPage;
        setPhotos(previous =>
          options?.reset
            ? mergeUniquePhotos([], nextPhotos)
            : mergeUniquePhotos(previous, nextPhotos)
        );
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
