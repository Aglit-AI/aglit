import { useCallback, useEffect, useRef, useState } from 'react';

import type { HomeBackgroundPersonalization } from '@aglit-ai/types';
import * as MediaLibrary from 'expo-media-library';

const INITIAL_DEVICE_PHOTO_BATCH_SIZE = 48;
const DEVICE_PHOTO_BATCH_SIZE = 24;
const AUTOLOAD_DEVICE_PHOTOS = false;

const toDevicePhotoSuggestion = (
  asset: MediaLibrary.Asset
): HomeBackgroundPersonalization | null => {
  const assetUrl = asset.uri?.trim();
  if (!assetUrl) {
    return null;
  }

  return {
    mediaType: 'image',
    filePath: asset.id,
    assetUrl,
    thumbnailAssetUrl: assetUrl,
    originalPhotoAssetUrl: assetUrl,
    originalPhotoFilePath: asset.id,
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

const hasPhotoPermission = (permission: MediaLibrary.PermissionResponse | null): boolean =>
  permission?.granted === true || permission?.accessPrivileges === 'limited';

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
        if (!(await MediaLibrary.isAvailableAsync())) {
          return [];
        }

        let permission = await MediaLibrary.getPermissionsAsync(false, ['photo']);
        if (!hasPhotoPermission(permission)) {
          if (!permission.canAskAgain) {
            return [];
          }
          permission = await MediaLibrary.requestPermissionsAsync(false, ['photo']);
        }
        if (!hasPhotoPermission(permission)) {
          return [];
        }

        if (options?.reset) {
          endCursorRef.current = null;
          hasNextPageRef.current = true;
        }

        const page = await MediaLibrary.getAssetsAsync({
          first: options?.reset ? INITIAL_DEVICE_PHOTO_BATCH_SIZE : DEVICE_PHOTO_BATCH_SIZE,
          after: options?.reset ? undefined : (endCursorRef.current ?? undefined),
          mediaType: MediaLibrary.MediaType.photo,
          sortBy: [[MediaLibrary.SortBy.creationTime, false]],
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
    void loadMorePhotos({ reset: true });
  }, [enabled, loadMorePhotos]);

  return {
    photos,
    loadMorePhotos,
  };
};
