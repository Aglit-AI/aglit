import { memo } from 'react';

import { CheckCircle, ExternalLink, XCircle } from 'lucide-react';

import { resolveSessionAssetSrc } from '../../../../../utils/sessionAssetUtils';
import { SecureImage } from '../../../../shared/SecureMedia';
import { ToolResponseProps, extractTypedOutput } from '../../shared';
import { KeyValueGrid } from '../../browserPreviewUtils';

/** Frame captured by the streaming interceptor */
interface CapturedFrame {
  path?: string;
  timestamp?: number;
  streamId?: string;
}

/** Response preview for p1_browser_session (operation=navigate) */
export const BrowserNavigateResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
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
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${success ? 'text-emerald-300' : 'text-rose-300'}`}>
        {success ? <CheckCircle size={16} /> : <XCircle size={16} />}
        <span className="font-medium">{success ? 'Page Loaded' : 'Navigation Failed'}</span>
      </div>
      <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 space-y-2">
        <div className="flex items-start gap-2 text-sm">
          <ExternalLink size={14} className="text-blue-400 shrink-0 mt-0.5" />
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono text-blue-200 hover:text-blue-100 underline break-all text-xs"
          >
            {url}
          </a>
        </div>
        {title && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Title:</span>
            <span className="text-slate-300 truncate">{title}</span>
          </div>
        )}
        {resolvedWindowId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Browser:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-xs">
              {resolvedWindowId}
            </code>
          </div>
        )}
        <KeyValueGrid
          rows={[
            { label: 'URL', value: resultUrl },
            { label: 'Capture', value: capturePath, mono: true },
            { label: 'Screenshot', value: screenshotPath, mono: true },
            { label: 'Trace', value: traceZipPath, mono: true },
            { label: 'Console', value: consoleLogsPath, mono: true },
            { label: 'Network', value: networkLogsPath, mono: true },
            { label: 'Debugger', value: debuggerEnabled },
            { label: 'Scripts', value: scriptCount },
            { label: 'Pause', value: pauseOnExceptions },
            { label: 'Browsers', value: browsers },
            { label: 'Count', value: count },
          ]}
        />
      </div>
      {screenshotUrl && (
        <div className="rounded-lg overflow-hidden border border-slate-700/60">
          <SecureImage
            src={screenshotUrl}
            alt={title || 'Page screenshot'}
            className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
            loading="lazy"
          />
        </div>
      )}
    </div>
  );
});
BrowserNavigateResponse.displayName = 'BrowserNavigateResponse';
