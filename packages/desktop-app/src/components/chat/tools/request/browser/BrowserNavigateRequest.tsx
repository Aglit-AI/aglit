import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { ExternalLink, Globe } from 'lucide-react';

import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_browser (action=navigate) */
export const BrowserNavigateRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const {
    operation,
    url,
    windowId,
    browserType,
    displayNumber,
    initialCookies,
    pauseOnStart,
    pauseOnExceptions,
  } = args as Record<string, unknown>;
  const reason = args.x_aglit_tool_reason;
  const resolvedUrl = typeof url === 'string' ? url : '';

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-blue-300">
        <Globe size={16} />
        <span className="font-medium">{t('toolRequest.navigateToUrl')}</span>
      </div>
      {reason && <div className="text-sm text-slate-400 italic">{reason}</div>}
      <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3">
        <div className="flex items-center gap-2">
          <ExternalLink size={14} className="text-blue-400 shrink-0" />
          <a
            href={resolvedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-mono text-blue-200 hover:text-blue-100 underline break-all"
          >
            {resolvedUrl}
          </a>
        </div>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.operation'), value: operation },
          { label: t('toolRequest.labels.window'), value: windowId, mono: true },
          { label: t('toolRequest.labels.browser'), value: browserType },
          { label: t('toolRequest.labels.display'), value: displayNumber },
          { label: t('toolRequest.labels.cookies'), value: initialCookies },
          { label: t('toolRequest.labels.pauseStart'), value: pauseOnStart },
          { label: t('toolRequest.labels.pauseErrors'), value: pauseOnExceptions },
        ]}
      />
    </div>
  );
});
BrowserNavigateRequest.displayName = 'BrowserNavigateRequest';
