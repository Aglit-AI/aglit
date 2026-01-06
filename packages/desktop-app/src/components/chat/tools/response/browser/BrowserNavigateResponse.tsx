import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CheckCircle, ExternalLink, XCircle } from 'lucide-react';

import { resolveSessionAssetSrc } from '../../../../../utils/sessionAssetUtils';
import { SecureImage } from '../../../../shared/SecureMedia';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

/** Frame captured by the streaming interceptor */
interface CapturedFrame {
  path?: string;
  timestamp?: number;
  streamId?: string;
}

/** Response preview for p1_browser (action=navigate) */
export const BrowserNavigateResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{
    windowId?: string;
    url?: string;
    title?: string;
    capturePath?: string;
    screenshotPath?: string;
    traceZipPath?: string;
    consoleLogsPath?: string;
    networkLogsPath?: string;
    debuggerEnabled?: boolean;
    scriptCount?: number;
    pauseOnExceptions?: string;
    browsers?: unknown[];
    count?: number;
  }>(_meta?.result, _meta);
  // _meta contains both the tool result and captured frames from the streaming interceptor
  const {
    windowId,
    url: resultUrl,
    title: resultTitle,
    capturePath,
    screenshotPath,
    traceZipPath,
    consoleLogsPath,
    networkLogsPath,
    debuggerEnabled,
    scriptCount,
    pauseOnExceptions,
    browsers,
    count,
  } = result || {};
  const url = (_meta?.url as string) || resultUrl || args.url || '';
  const title = (_meta?.title as string | undefined) || resultTitle;
  const resolvedWindowId = (_meta?.windowId as string | undefined) || windowId;
  const success = !isError;

  // Get screenshot from afterFrame or latestFrame (added by streaming interceptor)
  const afterFrame = _meta?.afterFrame as CapturedFrame | undefined;
  const latestFrame = _meta?.latestFrame as CapturedFrame | undefined;
  const framePath = afterFrame?.path || latestFrame?.path;
  const screenshotUrl = framePath ? resolveSessionAssetSrc([framePath]) : undefined;

  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}>
        {success ? <CheckCircle size={12} /> : <XCircle size={12} />}
        <span className="font-medium text-xs">
          {success ? t('toolResponse.pageLoaded') : t('toolResponse.navigationFailed')}
        </span>
      </div>
      <div className="rounded border border-emerald-500/30 bg-emerald-500/5 px-2 py-1.5 space-y-1">
        <div className="flex items-start gap-1.5 text-[10px]">
          <ExternalLink size={10} className="text-blue-400 shrink-0 mt-0.5" />
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono text-blue-200 hover:text-blue-100 underline break-all"
          >
            {url}
          </a>
        </div>
        {title && (
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="text-slate-500">{t('toolResponse.titleLabel')}:</span>
            <span className="text-slate-300 truncate">{title}</span>
          </div>
        )}
        {resolvedWindowId && (
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="text-slate-500">{t('toolResponse.browserLabel')}:</span>
            <code className="px-1 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-[9px]">
              {resolvedWindowId}
            </code>
          </div>
        )}
        <KeyValueGrid
          rows={[
            { label: t('toolResponse.labels.url'), value: resultUrl },
            { label: t('toolResponse.labels.capture'), value: capturePath, mono: true },
            { label: t('toolResponse.labels.screenshot'), value: screenshotPath, mono: true },
            { label: t('toolResponse.labels.trace'), value: traceZipPath, mono: true },
            { label: t('toolResponse.labels.console'), value: consoleLogsPath, mono: true },
            { label: t('toolResponse.labels.network'), value: networkLogsPath, mono: true },
            { label: t('toolResponse.labels.debugger'), value: debuggerEnabled },
            { label: t('toolResponse.labels.scripts'), value: scriptCount },
            { label: t('toolResponse.labels.pause'), value: pauseOnExceptions },
            { label: t('toolResponse.labels.browsers'), value: browsers },
            { label: t('toolResponse.labels.count'), value: count },
          ]}
        />
      </div>
      {screenshotUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={screenshotUrl}
            alt={title || t('toolResponse.pageScreenshot')}
            className="w-full h-auto max-h-[120px] object-contain bg-slate-900"
            loading="lazy"
          />
        </div>
      )}
    </div>
  );
});
BrowserNavigateResponse.displayName = 'BrowserNavigateResponse';
