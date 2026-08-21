import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';

import { TerminalStreamView } from '../live-stream/TerminalStreamView';
import { ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';

interface TerminalSnapshotPreviewProps {
  commandCount?: number;
  content?: string | null;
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
    content,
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
    if (effectiveStreamId) {
      return (
        <ToolLiveStreamPreview
          title={t('toolPreviews.terminal.snapshot')}
          streamLabel={streamLabel ?? undefined}
          streamIcon={streamIcon ?? undefined}
          streamId={effectiveStreamId}
          fallbackFrame={frame}
          streamSessionId={streamSessionId ?? undefined}
          terminalSessionId={terminalSessionId ?? windowId ?? undefined}
          terminalContent={content}
          resolveStreamById={resolveStreamById}
          resolveAssetUrl={resolveAssetUrl}
          preferLiveStreamFrames
        />
      );
    }

    const fallbackContent =
      content?.trim() ||
      (commandCount === undefined
        ? t('toolPreviews.terminal.snapshot')
        : `${t('toolPreviews.terminal.commandsCapturedLabel')} ${commandCount}`);

    return (
      <div className="h-[120px] min-h-[92px] w-full overflow-hidden rounded-lg">
        <TerminalStreamView
          content={fallbackContent}
          title={t('toolPreviews.terminal.snapshot')}
          variant="compact"
          interactive={false}
          autoFocusTerminal={false}
          hideFromAccessibility={false}
        />
      </div>
    );
  }
);
TerminalSnapshotPreview.displayName = 'TerminalSnapshotPreview';
