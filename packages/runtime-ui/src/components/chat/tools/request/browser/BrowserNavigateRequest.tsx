import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { ExternalLink } from 'lucide-react';

import { openExternalUrl } from '../../../../../utils/externalLinks';
import { RequestHeader } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

/** Request preview for p1_browser (action=navigate) */
export const BrowserNavigateRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const { url } = args as Record<string, unknown>;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const resolvedUrl = typeof url === 'string' ? url : '';

  return (
    <div className="space-y-1">
      <RequestHeader title={t('toolRequest.navigateToUrl')} reason={reason} />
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
