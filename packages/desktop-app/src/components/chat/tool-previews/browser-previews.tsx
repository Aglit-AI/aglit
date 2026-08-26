import { useTypedTranslation } from '@/i18n';

import { type ReactNode, memo } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import {
  Camera,
  CheckCircle,
  ExternalLink,
  File,
  Globe,
  Loader2,
  MousePointer,
  Scroll,
  Type,
  XCircle,
} from 'lucide-react';

import { openExternalUrl } from '../../../utils/externalLinks';
import { CodePreview } from '../live-stream/CodePreview';
import { ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { ScreenshotPreview } from './screenshot-preview';

interface BrowserNavigatePreviewProps {
  url: string;
  reason?: string;
  title?: string;
  screenshotUrl?: string;
}

/** Request preview for p1_browser (action=navigate) */
export const BrowserNavigatePreview = memo(
  ({ url, reason, title, screenshotUrl }: BrowserNavigatePreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={t('toolPreviews.browser.navigateToUrl')}
        icon={<Globe size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-border/70 bg-muted/20 px-4 py-3">
          <div className="flex items-center gap-2">
            <ExternalLink size={14} className="shrink-0 text-muted-foreground" />
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="break-all font-mono text-sm text-foreground/75 underline hover:text-foreground"
              onClick={event => {
                if (openExternalUrl(url)) {
                  event.preventDefault();
                }
              }}
            >
              {url}
            </a>
          </div>
          {title && (
            <div className="mt-2 text-xs text-muted-foreground">
              {t('toolPreviews.browser.pageTitleLabel', { title })}
            </div>
          )}
        </div>
      </ScreenshotPreview>
    );
  }
);
BrowserNavigatePreview.displayName = 'BrowserNavigatePreview';

interface BrowserNavigateResponsePreviewProps {
  url: string;
  title?: string;
  screenshotUrl?: string;
  windowId?: string;
  success?: boolean;
}

/** Response preview for p1_browser (action=navigate) */
export const BrowserNavigateResponsePreview = memo(
  ({ url, title, screenshotUrl, success = true }: BrowserNavigateResponsePreviewProps) => {
    const { t } = useTypedTranslation();

    return (
      <ScreenshotPreview
        title={
          success
            ? title || t('toolPreviews.browser.navigateToUrl')
            : t('toolPreviews.browser.navigationFailed')
        }
        icon={<Globe size={16} />}
        description={success && title ? url : undefined}
        screenshotUrl={screenshotUrl}
      >
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="block break-all text-xs text-black/70 underline hover:text-black"
          onClick={event => {
            if (openExternalUrl(url)) {
              event.preventDefault();
            }
          }}
        >
          {url}
        </a>
      </ScreenshotPreview>
    );
  }
);
BrowserNavigateResponsePreview.displayName = 'BrowserNavigateResponsePreview';

interface BrowserClickPreviewProps {
  reason?: string;
  x?: number;
  y?: number;
  selector?: string;
  screenshotUrl?: string;
  frameSrc?: string | null;
  overlay?: { xPercent: number; yPercent: number } | null;
  streamId?: string | null;
  streamSessionId?: string | null;
  resolveStreamById?: (streamId: string) => LiveStream | null;
  resolveAssetUrl?: (path: string) => string;
  displayName?: string;
  actionLabel?: string;
  appIcon?: string;
}

export const BrowserClickPreview = memo(
  ({
    reason,
    x,
    y,
    selector,
    screenshotUrl,
    frameSrc,
    overlay,
    streamId,
    streamSessionId,
    resolveStreamById,
    resolveAssetUrl,
    displayName,
    actionLabel,
    appIcon,
  }: BrowserClickPreviewProps) => {
    const { t } = useTypedTranslation();
    const title = displayName ?? t('toolPreviews.browser.clickElement');
    const visualFrameSrc = frameSrc ?? screenshotUrl;
    if (visualFrameSrc || streamId) {
      return (
        <ToolLiveStreamPreview
          title={title}
          frameSrc={visualFrameSrc}
          overlay={overlay ?? null}
          streamLabel={displayName ?? undefined}
          streamIcon={appIcon ?? undefined}
          actionLabel={actionLabel}
          reason={reason}
          streamId={streamId ?? undefined}
          streamSessionId={streamSessionId ?? undefined}
          resolveStreamById={resolveStreamById}
          resolveAssetUrl={resolveAssetUrl}
          preferLiveStreamFrames
          footer={
            x !== undefined && y !== undefined ? (
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
                <span>
                  {t('toolPreviews.browser.coordinatesLabel')}
                  <code className="ml-1 rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-orange-300">
                    ({x}, {y})
                  </code>
                </span>
                {selector ? <code className="max-w-[280px] truncate">{selector}</code> : null}
              </div>
            ) : undefined
          }
        />
      );
    }
    return (
      <ScreenshotPreview
        title={title}
        icon={
          appIcon ? (
            <ToolPillIcon
              src={appIcon}
              sizeClassName="h-3.5 w-3.5"
              fallback={<MousePointer size={12} />}
            />
          ) : (
            <MousePointer size={12} />
          )
        }
        status={
          actionLabel ? (
            <span className="text-[10px] font-normal text-neutral-400">({actionLabel})</span>
          ) : undefined
        }
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {x !== undefined && y !== undefined && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.browser.coordinatesLabel')}</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-orange-300 font-mono text-xs">
                ({x}, {y})
              </code>
            </div>
          )}
          {selector && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.browser.selectorLabel')}</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-orange-300 font-mono text-xs truncate max-w-[300px]">
                {selector}
              </code>
            </div>
          )}
        </div>
      </ScreenshotPreview>
    );
  }
);
BrowserClickPreview.displayName = 'BrowserClickPreview';

interface BrowserTypePreviewProps {
  text: string;
  reason?: string;
  selector?: string;
  screenshotUrl?: string;
  displayName?: string;
  actionLabel?: string;
  appIcon?: string;
}

export const BrowserTypePreview = memo(
  ({
    text,
    reason,
    selector,
    screenshotUrl,
    displayName,
    actionLabel,
    appIcon,
  }: BrowserTypePreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={displayName ?? t('toolPreviews.browser.typeText')}
        icon={
          appIcon ? (
            <ToolPillIcon src={appIcon} sizeClassName="h-3.5 w-3.5" fallback={<Type size={12} />} />
          ) : (
            <Type size={16} />
          )
        }
        status={
          actionLabel ? (
            <span className="text-[10px] font-normal text-neutral-400">({actionLabel})</span>
          ) : undefined
        }
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="space-y-2 rounded-lg border border-black/10 bg-white/55 px-4 py-3 text-black">
          {selector && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-black/55">{t('toolPreviews.browser.targetLabel')}</span>
              <code className="max-w-[300px] truncate rounded bg-black/5 px-2 py-0.5 font-mono text-xs text-black/75">
                {selector}
              </code>
            </div>
          )}
          <div className="rounded border border-black/10 bg-white/70 px-3 py-2">
            <span className="break-words font-mono text-sm text-black">{text}</span>
          </div>
        </div>
      </ScreenshotPreview>
    );
  }
);
BrowserTypePreview.displayName = 'BrowserTypePreview';

interface BrowserScrollPreviewProps {
  reason?: string;
  direction?: string;
  amount?: number;
  screenshotUrl?: string;
  displayName?: string;
  actionLabel?: string;
  appIcon?: string;
}

export const BrowserScrollPreview = memo(
  ({
    reason,
    direction,
    amount,
    screenshotUrl,
    displayName,
    actionLabel,
    appIcon,
  }: BrowserScrollPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={displayName ?? t('toolPreviews.browser.scrollPage')}
        icon={
          appIcon ? (
            <ToolPillIcon
              src={appIcon}
              sizeClassName="h-3.5 w-3.5"
              fallback={<Scroll size={12} />}
            />
          ) : (
            <Scroll size={12} />
          )
        }
        status={
          actionLabel ? (
            <span className="text-[10px] font-normal text-neutral-400">({actionLabel})</span>
          ) : undefined
        }
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        {(direction || amount !== undefined) && (
          <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
            {direction && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">{t('toolPreviews.browser.directionLabel')}</span>
                <span className="text-slate-300 capitalize">{direction}</span>
              </div>
            )}
            {amount !== undefined && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">{t('toolPreviews.browser.amountLabel')}</span>
                <span className="text-slate-300">{amount}px</span>
              </div>
            )}
          </div>
        )}
      </ScreenshotPreview>
    );
  }
);
BrowserScrollPreview.displayName = 'BrowserScrollPreview';

interface BrowserJavaScriptPreviewProps {
  code: string;
  reason?: string;
  appIcon?: string;
  screenshotUrl?: string;
  title?: string;
  actionLabel?: string;
}

/** Request preview - shows only the code */
export const BrowserJavaScriptPreview = memo((props: BrowserJavaScriptPreviewProps) => (
  <JavaScriptPreviewInner {...props} />
));
BrowserJavaScriptPreview.displayName = 'BrowserJavaScriptPreview';

const JavaScriptPreviewInner = ({
  code,
  reason,
  appIcon,
  screenshotUrl,
  title,
  actionLabel,
}: BrowserJavaScriptPreviewProps) => {
  const { t } = useTypedTranslation();
  return (
    <ScreenshotPreview
      title={title ?? t('toolPreviews.browser.executeJavaScript')}
      icon={
        appIcon ? (
          <ToolPillIcon src={appIcon} sizeClassName="h-3.5 w-3.5" fallback={<Globe size={12} />} />
        ) : (
          <Globe size={12} />
        )
      }
      status={
        actionLabel ? (
          <span className="text-[10px] font-normal text-neutral-400">({actionLabel})</span>
        ) : undefined
      }
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      <CodePreview
        value={code}
        language="javascript"
        textSize="xs"
        className="max-h-[120px] rounded border border-border bg-background text-foreground"
      />
    </ScreenshotPreview>
  );
};

interface BrowserJavaScriptResponsePreviewProps {
  stdout: string | null;
  stderr: string | null;
  appIcon?: string;
  screenshotUrl?: string;
  title?: string;
  actionLabel?: string;
  outputLanguage?: string;
  forceReadableText?: boolean;
}

/** Response preview - shows stdout/stderr from JS execution */
export const BrowserJavaScriptResponsePreview = memo(
  ({
    stdout,
    stderr,
    appIcon,
    screenshotUrl,
    title,
    actionLabel,
    outputLanguage = 'json',
    forceReadableText = false,
  }: BrowserJavaScriptResponsePreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={title ?? t('toolPreviews.browser.executeJavaScript')}
        status={
          actionLabel ? (
            <span className="text-[10px] font-normal text-neutral-400">({actionLabel})</span>
          ) : undefined
        }
        icon={
          appIcon ? (
            <ToolPillIcon
              src={appIcon}
              sizeClassName="h-3.5 w-3.5"
              fallback={<Globe size={12} />}
            />
          ) : (
            <Globe size={12} />
          )
        }
        screenshotUrl={screenshotUrl}
      >
        {stderr && (
          <CodePreview
            value={stderr}
            language="text"
            textSize="xs"
            className="max-h-[100px] rounded border border-rose-500/40 bg-background text-foreground"
            forceReadableText={forceReadableText}
          />
        )}
        {stdout && (
          <CodePreview
            value={typeof stdout === 'string' ? stdout : JSON.stringify(stdout, null, 2)}
            language={outputLanguage}
            textSize="xs"
            className="max-h-[120px] rounded border border-border bg-background text-foreground"
            forceReadableText={forceReadableText}
          />
        )}
        {!stdout && !stderr && (
          <div className="text-muted-foreground text-[10px] italic">
            {t('toolPreviews.browser.noOutput')}
          </div>
        )}
      </ScreenshotPreview>
    );
  }
);
BrowserJavaScriptResponsePreview.displayName = 'BrowserJavaScriptResponsePreview';

interface BrowserSnapshotPreviewProps {
  reason?: string;
  url?: string;
  title?: string;
  screenshotUrl?: string;
  displayName?: string;
  actionLabel?: string;
  appIcon?: string;
}

export const BrowserSnapshotPreview = memo(
  ({
    reason,
    url,
    title,
    screenshotUrl,
    displayName,
    actionLabel,
    appIcon,
  }: BrowserSnapshotPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={displayName ?? t('toolPreviews.browser.browserSnapshot')}
        icon={
          appIcon ? (
            <ToolPillIcon
              src={appIcon}
              sizeClassName="h-3.5 w-3.5"
              fallback={<Camera size={12} />}
            />
          ) : (
            <Camera size={12} />
          )
        }
        status={
          actionLabel ? (
            <span className="text-[10px] font-normal text-neutral-400">({actionLabel})</span>
          ) : undefined
        }
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        {(url || title) && (
          <div className="space-y-1.5 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2">
            {url && (
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <span className="shrink-0 text-neutral-500">
                  {t('toolPreviews.browser.urlLabel')}
                </span>
                <code className="min-w-0 max-w-[400px] truncate rounded bg-white px-2 py-0.5 font-mono text-[11px] text-neutral-700 ring-1 ring-neutral-200">
                  {url}
                </code>
              </div>
            )}
            {title && (
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <span className="shrink-0 text-neutral-500">
                  {t('toolPreviews.browser.titleLabel')}
                </span>
                <span className="max-w-[400px] truncate text-neutral-700">{title}</span>
              </div>
            )}
          </div>
        )}
      </ScreenshotPreview>
    );
  }
);
BrowserSnapshotPreview.displayName = 'BrowserSnapshotPreview';

interface BrowserDownloadPreviewProps {
  url: string;
  title?: string;
  icon?: ReactNode;
  fileName?: string;
  reason?: string;
  screenshotUrl?: string;
  streamId?: string;
  filePath?: string;
  isError?: boolean;
  errorMessage?: string;
}

export const BrowserDownloadPreview = memo(
  ({
    url,
    title,
    icon,
    fileName,
    reason,
    screenshotUrl,
    streamId,
    filePath,
    isError,
    errorMessage,
  }: BrowserDownloadPreviewProps) => (
    <BrowserDownloadPreviewInner
      url={url}
      title={title}
      icon={icon}
      fileName={fileName}
      reason={reason}
      screenshotUrl={screenshotUrl}
      streamId={streamId}
      filePath={filePath}
      isError={isError}
      errorMessage={errorMessage}
    />
  )
);
BrowserDownloadPreview.displayName = 'BrowserDownloadPreview';

const BrowserDownloadPreviewInner = ({
  url,
  title,
  icon,
  fileName,
  reason,
  screenshotUrl,
  streamId,
  filePath,
  isError,
  errorMessage,
}: BrowserDownloadPreviewProps) => {
  const { t } = useTypedTranslation();
  return (
    <ScreenshotPreview
      title={title || t('toolPreviews.browser.downloadFile')}
      icon={icon}
      reason={reason}
      screenshotUrl={screenshotUrl}
    >
      <div className="space-y-3 rounded-lg border border-border bg-background/60 px-4 py-3">
        <div className="flex items-start gap-2 text-sm">
          <span className="shrink-0 text-muted-foreground">
            {t('toolPreviews.browser.urlLabel')}
          </span>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all font-mono text-primary underline hover:opacity-80"
            onClick={event => {
              if (openExternalUrl(url)) {
                event.preventDefault();
              }
            }}
          >
            {url}
          </a>
        </div>
        {fileName && (
          <div className="flex items-center gap-2 text-sm">
            <File size={14} className="shrink-0 text-muted-foreground" />
            <span className="text-muted-foreground">{t('toolPreviews.browser.fileLabel')}</span>
            <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">
              {fileName}
            </code>
          </div>
        )}
        {filePath && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">{t('toolPreviews.browser.pathLabel')}</span>
            <code className="break-all rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">
              {filePath}
            </code>
          </div>
        )}
        {streamId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">{t('toolPreviews.browser.streamIdLabel')}</span>
            <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">
              {streamId}
            </code>
          </div>
        )}
        {isError && errorMessage && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3">
            <div className="flex items-center gap-2 text-sm text-destructive">
              <XCircle size={14} />
              <span>{errorMessage}</span>
            </div>
          </div>
        )}
      </div>
    </ScreenshotPreview>
  );
};

interface BrowserCheckDownloadProgressPreviewProps {
  streamId: string;
  status?: 'running' | 'completed' | 'error';
  progress?: number;
  fileName?: string;
  filePath?: string;
  totalBytes?: number;
  downloadedBytes?: number;
  errorMessage?: string;
}

export const BrowserCheckDownloadProgressPreview = memo(
  ({
    streamId,
    status,
    progress,
    fileName,
    filePath,
    totalBytes,
    downloadedBytes,
    errorMessage,
  }: BrowserCheckDownloadProgressPreviewProps) => {
    const { t } = useTypedTranslation();
    const statusIcon =
      status === 'completed' ? (
        <CheckCircle size={16} />
      ) : status === 'error' ? (
        <XCircle size={16} />
      ) : (
        <Loader2 size={16} className="animate-spin" />
      );

    const formatBytes = (bytes: number): string => {
      if (bytes === 0) return '0 B';
      const k = 1024;
      const sizes = ['B', 'KB', 'MB', 'GB'];
      const i = Math.floor(Math.log(bytes) / Math.log(k));
      return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
    };

    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-neutral-950">
          {statusIcon}
          <span className="font-medium">
            {status === 'completed'
              ? t('toolPreviews.browser.downloadComplete')
              : status === 'error'
                ? t('toolPreviews.browser.downloadFailed')
                : t('toolPreviews.browser.downloadProgress')}
          </span>
        </div>
        <div className="space-y-3 rounded-lg border border-border/70 bg-muted/20 px-4 py-3">
          {fileName && (
            <div className="flex items-center gap-2 text-sm">
              <File size={14} className="shrink-0 text-muted-foreground" />
              <span className="font-medium text-foreground">{fileName}</span>
            </div>
          )}
          <div className="flex items-center gap-2 text-sm">
            <span className="text-muted-foreground">{t('toolPreviews.browser.streamIdLabel')}</span>
            <code className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">
              {streamId}
            </code>
          </div>
          {status === 'running' && progress !== undefined && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">
                  {t('toolPreviews.browser.progressLabel')}
                </span>
                <span className="font-medium text-foreground">{progress}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-neutral-900 transition-all duration-300"
                  style={{ width: `${progress}%` }}
                />
              </div>
              {downloadedBytes !== undefined && totalBytes !== undefined && totalBytes > 0 && (
                <div className="text-center text-xs text-muted-foreground">
                  {formatBytes(downloadedBytes)} / {formatBytes(totalBytes)}
                </div>
              )}
            </div>
          )}
          {status === 'completed' && filePath && (
            <div className="flex items-start gap-2 text-sm">
              <span className="shrink-0 text-muted-foreground">
                {t('toolPreviews.browser.savedToLabel')}
              </span>
              <code className="break-all rounded bg-muted px-2 py-0.5 font-mono text-xs text-foreground">
                {filePath}
              </code>
            </div>
          )}
          {status === 'completed' && downloadedBytes !== undefined && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t('toolPreviews.browser.sizeLabel')}</span>
              <span className="text-foreground">{formatBytes(downloadedBytes)}</span>
            </div>
          )}
        </div>
        {status === 'error' && errorMessage && (
          <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3">
            <div className="flex items-start gap-2 text-sm text-destructive">
              <XCircle size={14} className="shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          </div>
        )}
      </div>
    );
  }
);
BrowserCheckDownloadProgressPreview.displayName = 'BrowserCheckDownloadProgressPreview';
