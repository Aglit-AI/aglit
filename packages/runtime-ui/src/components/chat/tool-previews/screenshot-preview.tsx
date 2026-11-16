import { type ReactNode, memo, useEffect, useRef, useState } from 'react';

import { ExpandableSecureImage } from '../../shared/ExpandableSecureMedia';
import { ToolPreviewHeader } from '../tools/components/ToolPreviewHeader';
import { TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX, useIsTimelineToolPreview } from './TimelineToolPreviewContext';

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
    const screenshotRef = useRef<HTMLDivElement>(null);
    const [hasEnteredPrefetchRange, setHasEnteredPrefetchRange] = useState(false);
    const shouldLoadScreenshot = !isTimelinePreview || hasEnteredPrefetchRange;

    useEffect(() => {
      const node = screenshotRef.current;
      if (shouldLoadScreenshot || !node) return;
      if (typeof IntersectionObserver === 'undefined') {
        setHasEnteredPrefetchRange(true);
        return;
      }

      // Mounting the secure image can start a signed fetch before native lazy loading applies.
      const observer = new IntersectionObserver(
        entries => {
          if (!entries.some(entry => entry.isIntersecting)) return;
          setHasEnteredPrefetchRange(true);
          observer.disconnect();
        },
        {
          root: node.closest('.session-timeline-virtuoso'),
          rootMargin: '320px 0px',
        }
      );
      observer.observe(node);
      return () => observer.disconnect();
    }, [shouldLoadScreenshot, screenshotUrl, imageError]);

    return (
      <div className="space-y-2 text-foreground">
        {(!isTimelinePreview || !screenshotUrl || imageError) ? (
          <ToolPreviewHeader icon={icon} title={title} status={status} reason={reason} />
        ) : null}
        {!isTimelinePreview && description ? (
          <div className="text-xs text-muted-foreground">{description}</div>
        ) : null}
        {screenshotUrl && !imageError && (
          <div
            ref={screenshotRef}
            className={
              isTimelinePreview
                ? 'overflow-hidden bg-background'
                : 'h-40 overflow-hidden rounded-lg bg-background'
            }
            style={isTimelinePreview ? { height: TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_PX } : undefined}
          >
            {shouldLoadScreenshot ? (
              <ExpandableSecureImage
                src={screenshotUrl}
                alt={title}
                dialogTitle={title}
                loading={isTimelinePreview ? 'eager' : undefined}
                containerClassName="h-full w-full"
                className="h-full w-full object-contain"
                onError={() => setFailedScreenshotUrl(screenshotUrl ?? null)}
              />
            ) : null}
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
