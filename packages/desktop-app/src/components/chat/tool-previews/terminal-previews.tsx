import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import type { LiveStream, VisualFrame } from '@aglit-ai/types';
import { Terminal } from 'lucide-react';

import { TerminalStreamView } from '../live-stream/TerminalStreamView';
import { ToolLiveStreamPreview } from '../live-stream/ToolLiveStreamPreview';
import { isTerminalProofImagePath } from '../live-stream/terminalAssetPath';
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

const readTerminalField = (value: string, label: string): string | undefined => {
  const match = value.match(new RegExp(`\\*\\*${label}:\\*\\*\\s*([^\\n]+)`, 'iu'));
  return match?.[1]?.trim() || undefined;
};

const parseTerminalPreviewContent = (
  value: string | null | undefined
): { content?: string; status?: string } => {
  const trimmed = value?.trim();
  if (!trimmed) return {};

  try {
    // Terminal view responses append navigation help after their JSON payload.
    const payload = trimmed.split(/\n\s*\*\*Explore Terminal History\*\*/u, 1)[0];
    const parsed = JSON.parse(payload) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      const isTransportEnvelope = [
        'eventCount',
        'bufferEntries',
        'isDelta',
        'windowId',
        'sessionId',
        'workingDirectory',
        'shell',
        'exitCode',
      ].some(key => key in record);
      if (isTransportEnvelope) {
        const nestedContent = record.output ?? record.content ?? record.error ?? record.message;
        return parseTerminalPreviewContent(
          typeof nestedContent === 'string' ? nestedContent : undefined
        );
      }
    }
  } catch {
    // Ordinary command output is not JSON.
  }

  const workingDirectory = readTerminalField(trimmed, 'Working Directory');
  const shell = readTerminalField(trimmed, 'Shell');
  const status = [workingDirectory, shell].filter(Boolean).join(' · ') || undefined;
  const commandOutput = trimmed.match(/\*\*(?:Command )?Output\*\*\s*```[^\n]*\n([\s\S]*?)```/iu);
  if (commandOutput) {
    return { content: commandOutput[1]?.trim() || undefined, status };
  }

  const error = readTerminalField(trimmed, 'Error');
  const isToolNarrative =
    trimmed.includes('Terminal Session ID') ||
    trimmed.includes('Input Sent to Terminal') ||
    trimmed.includes('Query Executed') ||
    trimmed.includes('Explore Terminal History') ||
    trimmed.includes('Terminal Session Creation Error');
  if (isToolNarrative) {
    return { content: error, status };
  }

  return { content: trimmed, status };
};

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
    const parsedPreview = parseTerminalPreviewContent(content);
    const fallbackContent = parsedPreview.content;
    const status = parsedPreview.status;

    // Timeline previews are persisted snapshots, not live terminal clients. A terminal/window id
    // by itself proves identity, not that preview content exists. Rendering ToolLiveStreamPreview
    // for an empty historical stream leaves a black card promising that content will arrive even
    // though the terminal action has already settled.
    const resolvedStream = streamId && resolveStreamById ? resolveStreamById(streamId) : null;
    const hasResolvedFrames = Boolean(resolvedStream?.frames?.length);
    if (emptyWhenNoContent && !fallbackContent) {
      return (
        <div className="space-y-1 py-1">
          <ToolPreviewHeader icon={<Terminal size={12} />} title={previewTitle} />
          {status && (
            <div className="truncate text-[10px] text-neutral-500" title={status}>
              {status}
            </div>
          )}
        </div>
      );
    }

    if (isTimelinePreview && !fallbackContent && !frame && !hasResolvedFrames) {
      return null;
    }

    const proofImageFrame =
      frame && 'path' in frame && isTerminalProofImagePath(frame.path) ? frame : null;

    const effectiveStreamId =
      streamId ?? windowId ?? (frame && 'path' in frame ? frame.path : null);
    if (effectiveStreamId) {
      return (
        <div className="min-w-0 space-y-1">
          {status && (
            <div className="truncate text-[10px] text-neutral-500" title={status}>
              {status}
            </div>
          )}
          <ToolLiveStreamPreview
            title={previewTitle}
            terminalHeaderTitle={terminalHeaderTitle}
            streamLabel={streamLabel ?? undefined}
            streamIcon={streamIcon ?? undefined}
            streamId={effectiveStreamId}
            fallbackFrame={frame}
            streamSessionId={streamSessionId ?? undefined}
            terminalSessionId={terminalSessionId ?? windowId ?? undefined}
            terminalContent={fallbackContent}
            resolveStreamById={resolveStreamById}
            resolveAssetUrl={resolveAssetUrl}
            preferLiveStreamFrames
            proofImagePath={
              proofImageFrame ? (proofImageFrame as { path: string }).path : undefined
            }
          />
        </div>
      );
    }

    if (!fallbackContent) {
      return (
        <div className="space-y-1 py-1">
          <ToolPreviewHeader icon={<Terminal size={12} />} title={previewTitle} />
          {commandCount !== undefined && (
            <div className="text-[10px] text-neutral-500">
              {t('toolPreviews.terminal.commandsCapturedLabel')} {commandCount}
            </div>
          )}
        </div>
      );
    }

    return (
      <div className="min-w-0 space-y-2">
        <ToolPreviewHeader icon={<Terminal size={12} />} title={previewTitle} />
        {status && (
          <div className="truncate text-[10px] text-neutral-500" title={status}>
            {status}
          </div>
        )}
        <div className="h-[120px] min-h-[92px] w-full overflow-hidden rounded-lg">
          <TerminalStreamView
            content={fallbackContent}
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
