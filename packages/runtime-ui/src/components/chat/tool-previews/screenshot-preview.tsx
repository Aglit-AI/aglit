import { type ReactNode, memo, useState } from 'react';

import { ExpandableSecureImage } from '../../shared/ExpandableSecureMedia';
import { ToolPreviewHeader } from '../tools/components/ToolPreviewHeader';
import { useIsTimelineToolPreview } from './TimelineToolPreviewContext';
import { useToolPreviewFocus } from './preview-focus';

interface ScreenshotPreviewProps {
  screenshotUrl?: string;
  title: string;
  icon: ReactNode;
  status?: ReactNode;
  description?: ReactNode;
  reason?: ReactNode;
  children?: ReactNode;
}

export const ScreenshotPreview = memo(
  ({
    screenshotUrl,
    title,
    icon,
    status,
    description,
    reason,
    children,
  }: ScreenshotPreviewProps) => {
    const [failedScreenshotUrl, setFailedScreenshotUrl] = useState<string | null>(null);
    const imageError = Boolean(screenshotUrl && failedScreenshotUrl === screenshotUrl);
    const isTimelinePreview = useIsTimelineToolPreview();
    const focusSavedTarget = useToolPreviewFocus();

    return (
      <div className="space-y-2 text-foreground">
        <ToolPreviewHeader icon={icon} title={title} status={status} reason={reason} />
        {!isTimelinePreview && description ? (
          <div className="text-xs text-muted-foreground">{description}</div>
        ) : null}
        {screenshotUrl && !imageError && (
          <div
            className={
              isTimelinePreview
                ? 'h-40 overflow-hidden bg-background'
                : 'h-40 overflow-hidden rounded-lg bg-background'
            }
          >
            <ExpandableSecureImage
              src={screenshotUrl}
              alt={title}
              dialogTitle={title}
              onActivate={focusSavedTarget}
              className="h-full w-full object-contain"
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
