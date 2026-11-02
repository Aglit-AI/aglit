/**
 * Office app request components - macOS app integrations.
 */
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Image } from 'lucide-react';

import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import {
  getPhotoRequestPreviewPhotos,
  hasVisiblePhotosRequestContent,
  resolvePhotoPreviewUrl,
} from '../../photosShared';
import { ToolRequestProps } from '../../shared';

// Office app: photos
export const PhotosRequest = memo(({ args, result, _meta }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const albumName = typeof args.albumName === 'string' ? args.albumName : undefined;
  const exportPath = args.exportPath as string | undefined;
  const previewPhotos = getPhotoRequestPreviewPhotos(result, _meta).slice(0, 1);
  const previewPhoto = previewPhotos[0];
  const previewLabel = previewPhoto
    ? previewPhoto.filename || previewPhoto.name || previewPhoto.title || 'Photo'
    : null;
  const previewUrl = previewPhoto ? resolvePhotoPreviewUrl(previewPhoto) : null;
  if (!hasVisiblePhotosRequestContent(args, result, _meta)) {
    return null;
  }
  return (
    <ScreenshotPreview
      screenshotUrl={previewUrl ?? undefined}
      icon={<Image size={12} />}
      title={albumName ? `Photos · ${albumName}` : 'Photos'}
      description={
        previewLabel ? (
          <span className="text-[10px] text-black/65">
            {previewLabel}
            {previewPhoto?.date ? ` · ${previewPhoto.date}` : ''}
          </span>
        ) : undefined
      }
    >
      {exportPath ? (
        <div className="text-[10px] text-black/65">
          {t('common.exportTo')}: {exportPath}
        </div>
      ) : null}
    </ScreenshotPreview>
  );
});
PhotosRequest.displayName = 'PhotosRequest';
