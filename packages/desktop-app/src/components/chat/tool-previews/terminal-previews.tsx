import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { Camera } from 'lucide-react';

import { ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';

interface TerminalSnapshotPreviewProps {
  commandCount?: number;
  windowId?: string;
  terminalSessionId?: string | null;
  streamLabel?: string | null;
  streamIcon?: string | null;
  streamId?: string | null;
  frame?: VisualFrame | null;
  streamSessionId?: string | null;
  resolveStreamById?: (streamId: string) => LiveStream | null;
  resolveAssetUrl?: (path: string) => string;
}

export const TerminalSnapshotPreview = memo(
  ({
    commandCount,
    windowId,
    terminalSessionId,
    streamLabel,
    streamIcon,
    streamId,
    frame,
    streamSessionId,
    resolveStreamById,
    resolveAssetUrl,
  }: TerminalSnapshotPreviewProps) => {
    const { t } = useTypedTranslation();
    const effectiveStreamId =
      streamId ?? windowId ?? (frame && 'path' in frame ? frame.path : null);
    const metadataFooter =
      commandCount !== undefined ? (
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
          {commandCount !== undefined ? (
            <span>
              {t('toolPreviews.terminal.commandsCapturedLabel')}
              <span className="ml-1 text-slate-200">{commandCount}</span>
            </span>
          ) : null}
        </div>
      ) : null;

    if (effectiveStreamId) {
      return (
        <div className="space-y-2">
          <ToolLiveStreamPreview
            title={t('toolPreviews.terminal.snapshot')}
            streamLabel={streamLabel ?? undefined}
            streamIcon={streamIcon ?? undefined}
            streamId={effectiveStreamId}
            fallbackFrame={frame}
            streamSessionId={streamSessionId ?? undefined}
            terminalSessionId={terminalSessionId ?? windowId ?? undefined}
            resolveStreamById={resolveStreamById}
            resolveAssetUrl={resolveAssetUrl}
            preferLiveStreamFrames
            footer={metadataFooter}
          />
        </div>
      );
    }

    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-neutral-950">
          <Camera size={16} />
          <span className="font-medium">{t('toolPreviews.terminal.snapshot')}</span>
        </div>
        <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 px-4 py-3">
          {commandCount !== undefined && (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">
                {t('toolPreviews.terminal.commandsCapturedLabel')}
              </span>
              <span className="text-foreground">{commandCount}</span>
            </div>
          )}
        </div>
      </div>
    );
  }
);
TerminalSnapshotPreview.displayName = 'TerminalSnapshotPreview';
