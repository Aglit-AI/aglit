import { memo } from 'react';

import { CheckCircle, ExternalLink, XCircle } from 'lucide-react';

import { resolveSessionAssetSrc } from '../../../../../utils/sessionAssetUtils';
import { SecureImage } from '../../../../shared/SecureMedia';
import { ToolResponseProps } from '../../shared';

/** Frame captured by the streaming interceptor */
interface CapturedFrame {
  path?: string;
  timestamp?: number;
  streamId?: string;
}

/** Response preview for p1_browser_navigate - shows the navigated page with screenshot */
export const BrowserNavigateResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  // _meta contains both the tool result and captured frames from the streaming interceptor
  const url = (_meta?.url as string) || args.url || '';
  const title = _meta?.title as string | undefined;
  const windowId = _meta?.windowId as string | undefined;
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
        {windowId && (
          <div className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">Browser:</span>
            <code className="px-2 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-xs">
              {windowId}
            </code>
          </div>
        )}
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
