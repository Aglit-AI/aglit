import { useTypedTranslation } from '@/i18n';

import { type ReactNode, memo } from 'react';

import { CheckCircle, File, Globe, Loader2, XCircle } from 'lucide-react';

import { openExternalUrl } from '../../../utils/externalLinks';
import { CodePreview } from '../live-stream/CodePreview';
import { ToolPillIcon } from '../shared/ToolPillIcon';
import { ScreenshotPreview } from './screenshot-preview';
import { JavaScriptConsolePreview } from './JavaScriptConsolePreview';

interface BrowserJavaScriptPreviewProps {
  code: string;
  reason?: string;
  appIcon?: string;
  appIconFallback?: ReactNode;
  targetApp?: string;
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
  appIconFallback,
  targetApp,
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
          <ToolPillIcon src={appIcon} sizeClassName="h-3.5 w-3.5" fallback={appIconFallback ?? <Globe size={12} />} />
        ) : (
          appIconFallback ?? <Globe size={12} />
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
      <JavaScriptConsolePreview targetApp={targetApp} code={code} />
    </ScreenshotPreview>
  );
};

interface BrowserJavaScriptResponsePreviewProps {
  code?: string;
  stdout: string | null;
  stderr: string | null;
  appIcon?: string;
  appIconFallback?: ReactNode;
  targetApp?: string;
  screenshotUrl?: string;
  title?: string;
  actionLabel?: string;
  outputLanguage?: string;
  forceReadableText?: boolean;
}

/** Response preview - shows stdout/stderr from JS execution */
export const BrowserJavaScriptResponsePreview = memo(
  ({
    code,
    stdout,
    stderr,
    appIcon,
    appIconFallback,
    targetApp,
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
              fallback={appIconFallback ?? <Globe size={12} />}
            />
          ) : (
            appIconFallback ?? <Globe size={12} />
          )
        }
        screenshotUrl={screenshotUrl}
      >
        {code ? (
          <JavaScriptConsolePreview targetApp={targetApp} code={code} stdout={stdout} stderr={stderr} completed
            outputLanguage={outputLanguage} emptyLabel={t('toolPreviews.browser.noOutput')} />
        ) : <>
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
        </>}
      </ScreenshotPreview>
    );
  }
);
BrowserJavaScriptResponsePreview.displayName = 'BrowserJavaScriptResponsePreview';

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
