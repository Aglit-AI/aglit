import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { openExternalUrl } from '../../../../../utils/externalLinks';
import { ScreenshotPreview } from '../../../tool-previews/screenshot-preview';
import { BrowserToolIcon } from '../../browserPreviewUtils';
import { ToolResponseProps, extractToolFramePath, extractTypedOutput } from '../../shared';

/** Response preview for p1_browser (action=navigate) */
export const BrowserNavigateResponse = memo(
  ({ args, result: rawResult, isError, _meta }: ToolResponseProps) => {
    const { t } = useTypedTranslation();
    const result = extractTypedOutput<{
      url?: string;
      title?: string;
      screenshotPath?: string;
      sessionAssetUri?: string;
      latestFrame?: { path?: string };
    }>(rawResult, _meta);

    const url = (_meta?.url as string) || result?.url || args.url || '';
    const title = (_meta?.title as string | undefined) || result?.title;
    const success = !isError;

    const framePath =
      extractToolFramePath(_meta) ??
      extractToolFramePath(result as Record<string, unknown> | undefined);
    const screenshotUrl = framePath ? resolveSessionAssetSrc([framePath]) : undefined;
    const appIcon =
      typeof _meta?.appIcon === 'string' && _meta.appIcon.trim().length > 0
        ? _meta.appIcon.trim()
        : null;
    const displayName =
      typeof _meta?.displayName === 'string' && _meta.displayName.trim().length > 0
        ? _meta.displayName.trim()
        : null;
    const actionLabel =
      typeof _meta?.actionLabel === 'string' && _meta.actionLabel.trim().length > 0
        ? _meta.actionLabel.trim()
        : args.action === 'open_tab'
          ? 'Open tab'
          : 'Navigate';
    const toolReason =
      typeof _meta?.toolReason === 'string' && _meta.toolReason.trim().length > 0
        ? _meta.toolReason.trim()
        : typeof args.x_aglit_ai_tool_reason === 'string'
          ? args.x_aglit_ai_tool_reason.trim()
          : null;

    return (
      <ScreenshotPreview
        screenshotUrl={screenshotUrl}
        icon={<BrowserToolIcon appIcon={appIcon} />}
        title={
          success
            ? displayName ?? (title ? `${actionLabel} · ${title}` : actionLabel)
            : t('toolResponse.navigationFailed')
        }
        status={
          success && actionLabel ? (
            <span className="text-[10px] font-normal text-neutral-400">({actionLabel})</span>
          ) : undefined
        }
        reason={toolReason}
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
  }
);
BrowserNavigateResponse.displayName = 'BrowserNavigateResponse';
