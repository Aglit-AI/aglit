import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { Terminal } from 'lucide-react';

import { TerminalStreamView } from '../live-stream/TerminalStreamView';
import { ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';
import { ToolPreviewHeader } from '../tools/components/ToolPreviewHeader';
import { useIsTimelineToolPreview } from './TimelineToolPreviewContext';

interface TerminalSnapshotPreviewProps {
  title?: string;
  executedCommand?: string | null;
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
  emptyWhenNoContent?: boolean;
}

export const TerminalSnapshotPreview = memo(
  ({
    title,
    executedCommand,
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
    emptyWhenNoContent = false,
  }: TerminalSnapshotPreviewProps) => {
    const { t } = useTypedTranslation();
    const isTimelinePreview = useIsTimelineToolPreview();
    const previewTitle = title ?? t('toolPreviews.terminal.snapshot');
    const normalizedExecutedCommand = executedCommand?.trim().replace(/\s+/g, ' ');
    const terminalHeaderTitle = normalizedExecutedCommand
      ? `${previewTitle} · ${normalizedExecutedCommand}`
      : previewTitle;
    const fallbackContent = content?.trim();

    // Timeline previews are persisted snapshots, not live terminal clients. A terminal/window id
    // by itself proves identity, not that preview content exists. Rendering ToolLiveStreamPreview
    // for an empty historical stream leaves a black card promising that content will arrive even
    // though the terminal action has already settled.
    const resolvedStream =
      streamId && resolveStreamById ? resolveStreamById(streamId) : null;
    const hasResolvedFrames = Boolean(resolvedStream?.frames?.length);
    if (isTimelinePreview && !fallbackContent && !frame && !hasResolvedFrames) {
      return null;
    }

    if (emptyWhenNoContent && !fallbackContent) {
      return (
        <div className="py-1">
          <ToolPreviewHeader icon={<Terminal size={12} />} title={previewTitle} />
        </div>
      );
    }

    const effectiveStreamId =
      streamId ?? windowId ?? (frame && 'path' in frame ? frame.path : null);
    if (effectiveStreamId) {
      return (
        <ToolLiveStreamPreview
          title={previewTitle}
          terminalHeaderTitle={terminalHeaderTitle}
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

    if (!fallbackContent && commandCount === undefined) {
      return (
        <div className="py-1">
          <ToolPreviewHeader icon={<Terminal size={12} />} title={previewTitle} />
        </div>
      );
    }

    const terminalContent =
      fallbackContent ?? `${t('toolPreviews.terminal.commandsCapturedLabel')} ${commandCount}`;

    return (
      <div className="min-w-0 space-y-2">
        <ToolPreviewHeader icon={<Terminal size={12} />} title={previewTitle} />
        <div
          className={`${isTimelinePreview ? 'h-[90px] min-h-[69px]' : 'h-[120px] min-h-[92px]'} w-full overflow-hidden rounded-lg`}
        >
          <TerminalStreamView
            content={terminalContent}
            title={terminalHeaderTitle}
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
