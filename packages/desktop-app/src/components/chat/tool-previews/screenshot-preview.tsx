import { memo, useState } from 'react';

import { SecureImage } from '../../shared/SecureMedia';
import { ToolPreviewHeader } from '../tools/components/ToolPreviewHeader';

interface ScreenshotPreviewProps {
  screenshotUrl?: string;
  title: string;
  icon: React.ReactNode;
  description?: React.ReactNode;
  reason?: React.ReactNode;
  children?: React.ReactNode;
}

export const ScreenshotPreview = memo(
  ({ screenshotUrl, title, icon, description, reason, children }: ScreenshotPreviewProps) => {
    const [failedScreenshotUrl, setFailedScreenshotUrl] = useState<string | null>(null);
    const imageError = Boolean(screenshotUrl && failedScreenshotUrl === screenshotUrl);

    return (
      <div className="space-y-2 text-foreground">
        <ToolPreviewHeader icon={icon} title={title} />
        {reason && <div className="text-[10px] text-muted-foreground italic">{reason}</div>}
        {description && <div className="text-xs text-muted-foreground">{description}</div>}
        {screenshotUrl && !imageError && (
          <div className="overflow-hidden rounded-lg border border-border bg-background">
            <SecureImage
              src={screenshotUrl}
              alt={title}
              className="w-full h-auto max-h-[400px] object-contain"
              onError={() => setFailedScreenshotUrl(screenshotUrl ?? null)}
            />
          </div>
        )}
        {/* Visual previews intentionally use one proof surface. Keep structured/textual
            details only as the fallback when no image can be rendered. */}
        {(!screenshotUrl || imageError) && children}
      </div>
    );
  }
);
ScreenshotPreview.displayName = 'ScreenshotPreview';
