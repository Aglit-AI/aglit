import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';

import { extractTypedOutput } from './shared';

export interface PhotoPreviewItem {
  id?: string;
  filename?: string;
  name?: string;
  title?: string;
  assetUrl?: string;
  thumbnailAssetUrl?: string;
  filePath?: string;
  thumbnailFilePath?: string;
  path?: string;
  photoPath?: string;
  date?: string;
}

interface PhotoRequestPayload {
  photos?: PhotoPreviewItem[];
}

const toLocalFilePreviewUrl = (path: string): string | null => {
  const trimmed = path.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith('/')) {
    return `file://${trimmed}`;
  }
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return `file:///${trimmed.replace(/\\/g, '/')}`;
  }
  return null;
};

export const resolvePhotoPreviewUrl = (photo: PhotoPreviewItem): string | null => {
  const resolved = resolveSessionAssetSrc([
    photo.thumbnailAssetUrl,
    photo.assetUrl,
    photo.thumbnailFilePath,
    photo.filePath,
    photo.path,
    photo.photoPath,
  ]);
  if (resolved) {
    return resolved;
  }

  return (
    toLocalFilePreviewUrl(photo.thumbnailFilePath ?? '') ??
    toLocalFilePreviewUrl(photo.filePath ?? '') ??
    toLocalFilePreviewUrl(photo.path ?? '') ??
    toLocalFilePreviewUrl(photo.photoPath ?? '')
  );
};

export const extractPhotoRequestPayload = (
  result: unknown,
  executionMeta?: Record<string, unknown>
): PhotoRequestPayload | null => {
  const candidates: unknown[] = [
    result,
    executionMeta?.result,
    executionMeta?.data,
    executionMeta,
    result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : null,
  ];

  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') {
      continue;
    }
    const record = candidate as Record<string, unknown>;
    if (Array.isArray(record.photos)) {
      return record as PhotoRequestPayload;
    }
    if (record.result && typeof record.result === 'object') {
      const nested = record.result as Record<string, unknown>;
      if (Array.isArray(nested.photos)) {
        return nested as PhotoRequestPayload;
      }
    }
  }

  return null;
};

export const getPhotoRequestPreviewPhotos = (
  result: unknown,
  executionMeta?: Record<string, unknown>
): PhotoPreviewItem[] => {
  const requestResult =
    extractPhotoRequestPayload(result, executionMeta) ??
    extractTypedOutput<PhotoRequestPayload>(result, executionMeta);
  return Array.isArray(requestResult?.photos) ? requestResult.photos : [];
};

export const hasVisiblePhotosRequestContent = (
  args: Record<string, unknown>,
  result: unknown,
  executionMeta?: Record<string, unknown>
): boolean => {
  const albumName = typeof args.albumName === 'string' ? args.albumName.trim() : '';
  const exportPath = typeof args.exportPath === 'string' ? args.exportPath.trim() : '';
  return (
    albumName.length > 0 ||
    exportPath.length > 0 ||
    getPhotoRequestPreviewPhotos(result, executionMeta).length > 0
  );
};
