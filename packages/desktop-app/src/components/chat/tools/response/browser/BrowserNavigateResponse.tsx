import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Globe } from 'lucide-react';

import { openExternalUrl } from '../../../../../utils/externalLinks';
import { ToolPillIcon } from '../../../shared/ToolPillIcon';
import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import { ToolResponseProps, extractToolFramePath, extractTypedOutput } from '../../shared';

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

  const framePath = extractToolFramePath(_meta);
  const screenshotUrl = framePath ? resolveSessionAssetSrc([framePath]) : undefined;
  const appIcon =
    typeof _meta?.appIcon === 'string' && _meta.appIcon.trim().length > 0
      ? _meta.appIcon.trim()
      : null;
  const actionLabel = args.action === 'open_tab' ? 'Open tab' : 'Navigate';

  return (
    <ScreenshotPreview
      screenshotUrl={screenshotUrl}
      icon={
        appIcon ? (
          <ToolPillIcon src={appIcon} sizeClassName="h-3.5 w-3.5" fallback={<Globe size={12} />} />
        ) : (
          <Globe size={12} />
        )
      }
      title={
        success
          ? title
            ? `${actionLabel} · ${title}`
            : actionLabel
          : t('toolResponse.navigationFailed')
      }
    >
      <div className="text-[10px] text-muted-foreground">
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="block truncate break-all font-mono underline hover:text-foreground"
          onClick={event => {
            if (openExternalUrl(url)) {
              event.preventDefault();
            }
          }}
        >
          {url}
        </a>
      </div>
    </ScreenshotPreview>
  );
});
BrowserNavigateResponse.displayName = 'BrowserNavigateResponse';
