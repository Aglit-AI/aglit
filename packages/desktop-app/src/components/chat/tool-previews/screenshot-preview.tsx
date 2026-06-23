import { memo, useState } from 'react';

import { SecureImage } from '../../shared/SecureMedia';

interface ScreenshotPreviewProps {
  screenshotUrl?: string;
  title: string;
  icon: React.ReactNode;
  description?: string;
  reason?: string;
  children?: React.ReactNode;
}

export const ScreenshotPreview = memo(
  ({ screenshotUrl, title, icon, description, reason, children }: ScreenshotPreviewProps) => {
    const [imageError, setImageError] = useState(false);

    return (
      <div className="space-y-3 text-black">
        <div className="flex items-center gap-2 text-black">
          {icon}
          <span className="font-medium">{title}</span>
        </div>
        {reason && <div className="text-[10px] text-black/55 italic">{reason}</div>}
        {description && <div className="text-sm text-black/70">{description}</div>}
        {screenshotUrl && !imageError && (
          <div className="overflow-hidden rounded-lg border border-black/10 bg-white">
            <SecureImage
              src={screenshotUrl}
              alt={title}
              className="w-full h-auto max-h-[400px] object-contain"
              onError={() => setImageError(true)}
            />
          </div>
        )}
        {children}
      </div>
    );
  }
);
ScreenshotPreview.displayName = 'ScreenshotPreview';
