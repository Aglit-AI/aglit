import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { CheckCircle, ExternalLink, XCircle } from 'lucide-react';

import { openExternalUrl } from '../../../../../utils/externalLinks';
import { resolveSessionAssetSrc } from '../../../../../utils/sessionAssetUtils';
import { SecureImage } from '../../../../shared/SecureMedia';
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
    url?: string;
    title?: string;
  }>(_meta?.result, _meta);

  const url = (_meta?.url as string) || result?.url || args.url || '';
  const title = (_meta?.title as string | undefined) || result?.title;
  const success = !isError;

  // Get screenshot from afterFrame or latestFrame
  const afterFrame = _meta?.afterFrame as CapturedFrame | undefined;
  const latestFrame = _meta?.latestFrame as CapturedFrame | undefined;
  const framePath = afterFrame?.path || latestFrame?.path;
  const screenshotUrl = framePath ? resolveSessionAssetSrc([framePath]) : undefined;

  return (
    <div className="space-y-1">
      <div
        className={`flex items-center gap-1.5 ${success ? 'text-emerald-300' : 'text-rose-300'}`}
      >
        {success ? <CheckCircle size={12} /> : <XCircle size={12} />}
        <span className="font-medium text-[11px]">
          {success ? t('toolResponse.pageLoaded') : t('toolResponse.navigationFailed')}
        </span>
      </div>
      <div className="flex items-center gap-1.5 text-[10px]">
        <ExternalLink size={10} className="text-blue-400 shrink-0" />
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="font-mono text-blue-200 hover:text-blue-100 underline break-all truncate"
          onClick={event => {
            if (openExternalUrl(url)) {
              event.preventDefault();
            }
          }}
        >
          {url}
        </a>
      </div>
      {title && <div className="text-[10px] text-slate-400 truncate">{title}</div>}
      {screenshotUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={screenshotUrl}
            alt={title || t('toolResponse.pageLoaded')}
            className="w-full h-auto max-h-[100px] object-contain bg-slate-900"
            loading="lazy"
          />
        </div>
      )}
    </div>
  );
});
BrowserNavigateResponse.displayName = 'BrowserNavigateResponse';
