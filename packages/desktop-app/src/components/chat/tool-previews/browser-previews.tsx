import { useTypedTranslation } from '@/i18n';

import { memo, useState } from 'react';

import {
  Camera,
  CheckCircle,
  Code,
  Download,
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
import { SecureImage } from '../../shared/SecureMedia';
import { CodePreview } from '../live-stream/CodePreview';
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
        <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3">
          <div className="flex items-center gap-2">
            <ExternalLink size={14} className="text-blue-400 shrink-0" />
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-mono text-blue-200 hover:text-blue-100 underline break-all"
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
            <div className="mt-2 text-xs text-slate-400">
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
  ({
    url,
    title,
    screenshotUrl,
    windowId,
    success = true,
  }: BrowserNavigateResponsePreviewProps) => {
    const { t } = useTypedTranslation();
    const [imageError, setImageError] = useState(false);

    return (
      <div className="space-y-3">
        <div
          className={`flex items-center gap-2 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
        >
          {success ? <CheckCircle size={16} /> : <XCircle size={16} />}
          <span className="font-medium">
            {success
              ? t('toolPreviews.browser.pageLoaded')
              : t('toolPreviews.browser.navigationFailed')}
          </span>
        </div>
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 space-y-2">
          <div className="flex items-start gap-2 text-sm">
            <ExternalLink size={14} className="text-blue-400 shrink-0 mt-0.5" />
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="font-mono text-blue-200 hover:text-blue-100 underline break-all text-xs"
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
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.browser.titleLabel')}</span>
              <span className="text-slate-300 truncate">{title}</span>
            </div>
          )}
          {windowId && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.browser.browserLabel')}</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-xs">
                {windowId}
              </code>
            </div>
          )}
        </div>
        {screenshotUrl && !imageError && (
          <div className="rounded-lg border border-slate-700/60 overflow-hidden">
            <SecureImage
              src={screenshotUrl}
              alt={title || t('toolPreviews.browser.pageScreenshotAlt')}
              className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
              onError={() => setImageError(true)}
            />
          </div>
        )}
      </div>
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
}

export const BrowserClickPreview = memo(
  ({ reason, x, y, selector, screenshotUrl }: BrowserClickPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={t('toolPreviews.browser.clickElement')}
        icon={<MousePointer size={16} />}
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
}

export const BrowserTypePreview = memo(
  ({ text, reason, selector, screenshotUrl }: BrowserTypePreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={t('toolPreviews.browser.typeText')}
        icon={<Type size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
          {selector && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.browser.targetLabel')}</span>
              <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs truncate max-w-[300px]">
                {selector}
              </code>
            </div>
          )}
          <div className="rounded bg-purple-500/20 border border-purple-500/40 px-3 py-2">
            <span className="text-sm text-purple-200 font-mono">{text}</span>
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
}

export const BrowserScrollPreview = memo(
  ({ reason, direction, amount, screenshotUrl }: BrowserScrollPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={t('toolPreviews.browser.scrollPage')}
        icon={<Scroll size={16} />}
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
}

/** Request preview - shows only the code */
export const BrowserJavaScriptPreview = memo(({ code }: BrowserJavaScriptPreviewProps) => (
  <JavaScriptPreviewInner code={code} />
));
BrowserJavaScriptPreview.displayName = 'BrowserJavaScriptPreview';

const JavaScriptPreviewInner = ({ code }: { code: string }) => {
  const { t } = useTypedTranslation();
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-amber-300">
        <Code size={12} />
        <span className="font-medium text-[11px]">
          {t('toolPreviews.browser.executeJavaScript')}
        </span>
      </div>
      <CodePreview
        value={code}
        language="javascript"
        textSize="xs"
        className="max-h-[120px] rounded border border-slate-700/60"
      />
    </div>
  );
};

interface BrowserJavaScriptResponsePreviewProps {
  stdout: string | null;
  stderr: string | null;
}

/** Response preview - shows stdout/stderr from JS execution */
export const BrowserJavaScriptResponsePreview = memo(
  ({ stdout, stderr }: BrowserJavaScriptResponsePreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <div className="space-y-1">
        {stderr && (
          <CodePreview
            value={stderr}
            language="text"
            textSize="xs"
            className="max-h-[100px] rounded border border-rose-500/40"
          />
        )}
        {stdout && (
          <CodePreview
            value={typeof stdout === 'string' ? stdout : JSON.stringify(stdout, null, 2)}
            language="json"
            textSize="xs"
            className="max-h-[120px] rounded border border-slate-700/60"
          />
        )}
        {!stdout && !stderr && (
          <div className="text-slate-500 text-[10px] italic">
            {t('toolPreviews.browser.noOutput')}
          </div>
        )}
      </div>
    );
  }
);
BrowserJavaScriptResponsePreview.displayName = 'BrowserJavaScriptResponsePreview';

interface BrowserSnapshotPreviewProps {
  reason?: string;
  url?: string;
  title?: string;
  screenshotUrl?: string;
}

export const BrowserSnapshotPreview = memo(
  ({ reason, url, title, screenshotUrl }: BrowserSnapshotPreviewProps) => {
    const { t } = useTypedTranslation();
    return (
      <ScreenshotPreview
        title={t('toolPreviews.browser.browserSnapshot')}
        icon={<Camera size={16} />}
        reason={reason}
        screenshotUrl={screenshotUrl}
      >
        {(url || title) && (
          <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-2">
            {url && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">{t('toolPreviews.browser.urlLabel')}</span>
                <code className="px-2 py-0.5 rounded bg-slate-800 text-blue-300 font-mono text-xs truncate max-w-[400px]">
                  {url}
                </code>
              </div>
            )}
            {title && (
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">{t('toolPreviews.browser.titleLabel')}</span>
                <span className="text-slate-300 truncate max-w-[400px]">{title}</span>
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
  fileName?: string;
  reason?: string;
  streamId?: string;
  filePath?: string;
  isError?: boolean;
  errorMessage?: string;
}

export const BrowserDownloadPreview = memo(
  ({
    url,
    fileName,
    reason,
    streamId,
    filePath,
    isError,
    errorMessage,
  }: BrowserDownloadPreviewProps) => (
    <BrowserDownloadPreviewInner
      url={url}
      fileName={fileName}
      reason={reason}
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
  fileName,
  reason,
  streamId,
  filePath,
  isError,
  errorMessage,
}: BrowserDownloadPreviewProps) => {
  const { t } = useTypedTranslation();
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        <Download size={16} />
        <span className="font-medium">{t('toolPreviews.browser.downloadFile')}</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3 space-y-3">
        <div className="flex items-start gap-2 text-sm">
          <span className="text-slate-500 shrink-0">{t('toolPreviews.browser.urlLabel')}</span>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono text-blue-300 hover:text-blue-200 underline break-all"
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
            <File size={14} className="text-slate-500 shrink-0" />
            <span className="text-slate-500">{t('toolPreviews.browser.fileLabel')}</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
              {fileName}
            </code>
          </div>
        )}
        {filePath && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">{t('toolPreviews.browser.pathLabel')}</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs break-all">
              {filePath}
            </code>
          </div>
        )}
        {streamId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">{t('toolPreviews.browser.streamIdLabel')}</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-xs">
              {streamId}
            </code>
          </div>
        )}
      </div>
      {isError && errorMessage && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3">
          <div className="flex items-center gap-2 text-rose-300 text-sm">
            <XCircle size={14} />
            <span>{errorMessage}</span>
          </div>
        </div>
      )}
    </div>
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
        <CheckCircle size={16} className="text-emerald-400" />
      ) : status === 'error' ? (
        <XCircle size={16} className="text-rose-400" />
      ) : (
        <Loader2 size={16} className="text-blue-400 animate-spin" />
      );

    const statusColor =
      status === 'completed'
        ? 'text-emerald-300'
        : status === 'error'
          ? 'text-rose-300'
          : 'text-blue-300';

    const statusBorderColor =
      status === 'completed'
        ? 'border-emerald-500/40'
        : status === 'error'
          ? 'border-rose-500/40'
          : 'border-blue-500/40';

    const formatBytes = (bytes: number): string => {
      if (bytes === 0) return '0 B';
      const k = 1024;
      const sizes = ['B', 'KB', 'MB', 'GB'];
      const i = Math.floor(Math.log(bytes) / Math.log(k));
      return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
    };

    return (
      <div className="space-y-3">
        <div className={`flex items-center gap-2 ${statusColor}`}>
          {statusIcon}
          <span className="font-medium">
            {status === 'completed'
              ? t('toolPreviews.browser.downloadComplete')
              : status === 'error'
                ? t('toolPreviews.browser.downloadFailed')
                : t('toolPreviews.browser.downloadProgress')}
          </span>
        </div>
        <div
          className={`rounded-lg border ${statusBorderColor} bg-slate-900/60 px-4 py-3 space-y-3`}
        >
          {fileName && (
            <div className="flex items-center gap-2 text-sm">
              <File size={14} className="text-slate-500 shrink-0" />
              <span className="text-slate-300 font-medium">{fileName}</span>
            </div>
          )}
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">{t('toolPreviews.browser.streamIdLabel')}</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-xs">
              {streamId}
            </code>
          </div>
          {status === 'running' && progress !== undefined && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-400">{t('toolPreviews.browser.progressLabel')}</span>
                <span className="text-blue-300 font-medium">{progress}%</span>
              </div>
              <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-500 rounded-full transition-all duration-300"
                  style={{ width: `${progress}%` }}
                />
              </div>
              {downloadedBytes !== undefined && totalBytes !== undefined && totalBytes > 0 && (
                <div className="text-xs text-slate-500 text-center">
                  {formatBytes(downloadedBytes)} / {formatBytes(totalBytes)}
                </div>
              )}
            </div>
          )}
          {status === 'completed' && filePath && (
            <div className="flex items-start gap-2 text-sm">
              <span className="text-slate-500 shrink-0">
                {t('toolPreviews.browser.savedToLabel')}
              </span>
              <code className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-mono text-xs break-all">
                {filePath}
              </code>
            </div>
          )}
          {status === 'completed' && downloadedBytes !== undefined && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-slate-500">{t('toolPreviews.browser.sizeLabel')}</span>
              <span className="text-emerald-300">{formatBytes(downloadedBytes)}</span>
            </div>
          )}
        </div>
        {status === 'error' && errorMessage && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3">
            <div className="flex items-start gap-2 text-rose-300 text-sm">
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
