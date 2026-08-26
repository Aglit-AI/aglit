import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { Terminal } from 'lucide-react';

import { TerminalStreamView } from '../live-stream/TerminalStreamView';
import { ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';
import { ToolPreviewHeader } from '../tools/components/ToolPreviewHeader';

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

    const fallbackContent = content?.trim();

    if (!fallbackContent && commandCount === undefined) {
      return (
        <div className="py-1">
          <ToolPreviewHeader
            icon={<Terminal size={12} />}
            title={t('toolPreviews.terminal.snapshot')}
          />
        </div>
      );
    }

    const terminalContent =
      fallbackContent ?? `${t('toolPreviews.terminal.commandsCapturedLabel')} ${commandCount}`;

    return (
      <div className="min-w-0 space-y-2">
        <ToolPreviewHeader
          icon={<Terminal size={12} />}
          title={t('toolPreviews.terminal.snapshot')}
        />
        <div className="h-[120px] min-h-[92px] w-full overflow-hidden rounded-lg">
          <TerminalStreamView
            content={terminalContent}
            title={t('toolPreviews.terminal.snapshot')}
            variant="compact"
            interactive={false}
            autoFocusTerminal={false}
            hideFromAccessibility={false}
          />
        </div>
      </div>
    );
  }
);
TerminalSnapshotPreview.displayName = 'TerminalSnapshotPreview';
