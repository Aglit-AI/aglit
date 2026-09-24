/**
 * Office app response components - macOS app integrations.
 */
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Image } from 'lucide-react';

import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import { resolvePhotoPreviewUrl } from '../../photosShared';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

// Office app: photos
export const PhotosResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = args.action as string;
  const result = extractTypedOutput<{
    albums?: Array<{ id?: string; name?: string; photoCount?: number }>;
    photos?: Array<{
      id?: string;
      filename?: string;
      name?: string;
      title?: string;
      date?: string;
      width?: number;
      height?: number;
      assetUrl?: string;
      thumbnailAssetUrl?: string;
      filePath?: string;
      thumbnailFilePath?: string;
      path?: string;
      photoPath?: string;
    }>;
    message?: string;
    success?: boolean;
    operation?: string;
  }>(_meta?.result, _meta);
  const photoCount = Array.isArray(result?.photos) ? result.photos.length : 0;
  const albumCount = Array.isArray(result?.albums) ? result.albums.length : 0;
  const previewPhotos = Array.isArray(result?.photos) ? result.photos.slice(0, 1) : [];
  const previewPhoto = previewPhotos[0];
  const previewUrl = previewPhoto ? resolvePhotoPreviewUrl(previewPhoto) : null;
  const previewLabel = previewPhoto
    ? previewPhoto.filename || previewPhoto.name || previewPhoto.title || t('toolResponse.photo')
    : null;
  return (
    <ScreenshotPreview
      screenshotUrl={previewUrl ?? undefined}
      icon={<Image size={12} />}
      title={t('toolResponse.photosAction', { action: action || 'View' })}
      description={
        previewLabel ? (
          <span className="text-[10px] text-black/65">
            {previewLabel}
            {previewPhoto?.date ? ` · ${previewPhoto.date}` : ''}
          </span>
        ) : undefined
      }
    >
      <div className="text-[10px] text-black/65">
        {result?.message ||
          [
            albumCount > 0 ? t('toolResponse.albumCount', { count: albumCount }) : null,
            photoCount > 0 ? t('toolResponse.photoCount', { count: photoCount }) : null,
          ]
            .filter(Boolean)
            .join(' · ') ||
          (isError ? t('toolResponse.failed') : t('toolResponse.success'))}
      </div>
    </ScreenshotPreview>
  );
});
PhotosResponse.displayName = 'PhotosResponse';
