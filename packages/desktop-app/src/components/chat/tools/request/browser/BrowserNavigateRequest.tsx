import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { ExternalLink, Globe } from 'lucide-react';

import { openExternalUrl } from '../../../../../utils/externalLinks';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_browser (action=navigate) */
export const BrowserNavigateRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const { url } = args as Record<string, unknown>;
  const resolvedUrl = typeof url === 'string' ? url : '';

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-blue-300">
        <Globe size={12} />
        <span className="font-medium text-[11px]">{t('toolRequest.navigateToUrl')}</span>
      </div>
      <div className="flex items-center gap-1.5 text-[10px]">
        <ExternalLink size={10} className="text-blue-400 shrink-0" />
        <a
          href={resolvedUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="font-mono text-blue-200 hover:text-blue-100 underline break-all truncate"
          onClick={event => {
            if (openExternalUrl(resolvedUrl)) {
              event.preventDefault();
            }
          }}
        >
          {resolvedUrl}
        </a>
      </div>
    </div>
  );
});
BrowserNavigateRequest.displayName = 'BrowserNavigateRequest';
