import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { Camera, MousePointer, Move, Scroll } from 'lucide-react';

import { ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';
import { ScreenshotPreview } from './screenshot-preview';

interface DesktopViewPreviewProps {
  reason?: string;
  screenshotUrl?: string;
  displayId?: number;
  appName?: string;
  displayName?: string;
  actionLabel?: string;
  windowTitle?: string;
  appIcon?: string;
  streamId?: string | null;
  streamSessionId?: string | null;
  fallbackFrame?: VisualFrame | null;
  resolveStreamById?: (streamId: string) => LiveStream | null;
  resolveAssetUrl?: (path: string) => string;
}

export const DesktopViewPreview = memo(
  ({
    reason,
    screenshotUrl,
    displayId,
    appName,
    displayName,
    actionLabel,
    windowTitle,
    appIcon,
    streamId,
    streamSessionId,
    fallbackFrame,
    resolveStreamById,
    resolveAssetUrl,
  }: DesktopViewPreviewProps) => {
    const { t } = useTypedTranslation();
    const title =
      displayName ??
      appName ??
      (displayId !== undefined
        ? t('toolPreviews.desktop.viewWithDisplay', { displayId })
        : t('toolPreviews.desktop.view'));
    return (
      <ToolLiveStreamPreview
        title={title}
        frameSrc={screenshotUrl}
        streamLabel={windowTitle ?? appName ?? title}
        streamIcon={appIcon}
        actionLabel={actionLabel}
        reason={reason}
        streamId={streamId}
        streamSessionId={streamSessionId}
        fallbackFrame={fallbackFrame}
        resolveStreamById={resolveStreamById}
        resolveAssetUrl={resolveAssetUrl}
        preferLiveStreamFrames
      />
    );
  }
);
DesktopViewPreview.displayName = 'DesktopViewPreview';

export const DesktopScreenshotPreview = memo(
  ({ reason, screenshotUrl, displayId }: DesktopViewPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={
          displayId !== undefined
            ? `${t('toolResponse.screenshot')} (Display ${displayId})`
            : t('toolResponse.screenshot')
        }
        icon={<Camera size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      />
    );
  }
);
DesktopScreenshotPreview.displayName = 'DesktopScreenshotPreview';

interface DesktopClickPreviewProps {
  reason?: string;
  x: number;
  y: number;
  clickType?: string;
  screenshotUrl?: string;
  frameSrc?: string | null;
  overlay?: { xPercent: number; yPercent: number } | null;
  streamLabel?: string | null;
  streamIcon?: string | null;
  displayName?: string;
  actionLabel?: string;
  streamId?: string | null;
  streamSessionId?: string | null;
  resolveStreamById?: (streamId: string) => LiveStream | null;
  resolveAssetUrl?: (path: string) => string;
}

export const DesktopClickPreview = memo(
  ({
    reason,
    x,
    y,
    clickType,
    screenshotUrl,
    frameSrc,
    overlay,
    streamLabel,
    streamIcon,
    displayName,
    actionLabel,
    streamId,
    streamSessionId,
    resolveStreamById,
    resolveAssetUrl,
  }: DesktopClickPreviewProps) => {
    const { t } = useTypedTranslation();
    if (frameSrc || streamId) {
      return (
        <div className="space-y-2">
          <ToolLiveStreamPreview
            title={displayName ?? t('toolPreviews.desktop.click')}
            frameSrc={frameSrc}
            overlay={overlay ?? null}
            streamLabel={streamLabel ?? undefined}
            streamIcon={streamIcon ?? undefined}
            actionLabel={actionLabel}
            reason={reason}
            streamId={streamId ?? undefined}
            streamSessionId={streamSessionId ?? undefined}
            resolveStreamById={resolveStreamById}
            resolveAssetUrl={resolveAssetUrl}
            preferLiveStreamFrames
            footer={
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
                <span>
                  {t('toolPreviews.desktop.coordinatesLabel')}
                  <code className="ml-1 rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-orange-300">
                    ({x}, {y})
                  </code>
                </span>
                {clickType ? <span className="capitalize">{clickType}</span> : null}
              </div>
            }
          />
        </div>
      );
    }

    return (
      <ScreenshotPreview
        title={t('toolPreviews.desktop.click')}
        icon={<MousePointer size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">{t('toolPreviews.desktop.coordinatesLabel')}</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-orange-300 font-mono text-xs">
              ({x}, {y})
            </code>
          </div>
          {clickType && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.desktop.clickTypeLabel')}</span>
              <span className="text-slate-300 capitalize">{clickType}</span>
            </div>
          )}
        </div>
      </ScreenshotPreview>
    );
  }
);
DesktopClickPreview.displayName = 'DesktopClickPreview';

interface DesktopScrollPreviewProps {
  reason?: string;
  direction?: string;
  amount?: number;
  screenshotUrl?: string;
}

export const DesktopScrollPreview = memo(
  ({ reason, direction, amount, screenshotUrl }: DesktopScrollPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={t('toolPreviews.desktop.scroll')}
        icon={<Scroll size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        {(direction || amount !== undefined) && (
          <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 px-4 py-3">
            {direction && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">{t('toolPreviews.desktop.directionLabel')}</span>
                <span className="text-slate-300 capitalize">{direction}</span>
              </div>
            )}
            {amount !== undefined && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">{t('toolPreviews.desktop.amountLabel')}</span>
                <span className="text-slate-300">{amount}px</span>
              </div>
            )}
          </div>
        )}
      </ScreenshotPreview>
    );
  }
);
DesktopScrollPreview.displayName = 'DesktopScrollPreview';

interface DesktopDragPreviewProps {
  reason?: string;
  startX?: number;
  startY?: number;
  endX?: number;
  endY?: number;
  screenshotUrl?: string;
}

export const DesktopDragPreview = memo(
  ({ reason, startX, startY, endX, endY, screenshotUrl }: DesktopDragPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={t('toolPreviews.desktop.drag')}
        icon={<Move size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        {startX !== undefined && startY !== undefined && (
          <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t('toolPreviews.desktop.fromLabel')}</span>
              <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">
                ({startX}, {startY})
              </code>
            </div>
            {endX !== undefined && endY !== undefined && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground">{t('toolPreviews.desktop.toLabel')}</span>
                <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">
                  ({endX}, {endY})
                </code>
              </div>
            )}
          </div>
        )}
      </ScreenshotPreview>
    );
  }
);
DesktopDragPreview.displayName = 'DesktopDragPreview';
