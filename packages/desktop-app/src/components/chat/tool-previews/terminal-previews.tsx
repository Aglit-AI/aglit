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

export interface TerminalSessionPreviewItem {
  id: string;
  name: string;
}

interface TerminalActionTimelinePreviewProps {
  action: string;
  command?: string | null;
  content?: string | null;
  isError?: boolean;
  isResponse: boolean;
  terminalId?: string | null;
  sessions?: TerminalSessionPreviewItem[];
}

export const TerminalSessionListPreview = memo(
  ({ sessions }: { sessions: TerminalSessionPreviewItem[] }) => {
    const { t } = useTypedTranslation();
    return (
      <div className="min-w-0 space-y-1.5 text-foreground">
        <ToolPreviewHeader
          icon={<Terminal size={12} />}
          title={t('toolResponse.sessionCount', { count: sessions.length })}
        />
        <div className="flex snap-x gap-2 overflow-x-auto pb-1">
          {sessions.map(session => (
            <div
              key={session.id}
              className="min-w-[148px] max-w-[220px] snap-start rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-2"
            >
              <div
                className="truncate text-[11px] font-medium text-neutral-900"
                title={session.name}
              >
                {session.name}
              </div>
              <div
                className="mt-0.5 truncate font-mono text-[9px] text-neutral-500"
                title={session.id}
              >
                {session.id}
              </div>
            </div>
          ))}
          {sessions.length === 0 ? (
            <div className="text-[10px] text-neutral-500">No terminal sessions</div>
          ) : null}
        </div>
      </div>
    );
  }
);
TerminalSessionListPreview.displayName = 'TerminalSessionListPreview';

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

const formatTerminalAction = (action: string): string => {
  switch (action) {
    case 'type':
    case 'run_command':
      return 'Run command';
    case 'open':
      return 'Open terminal';
    case 'close':
      return 'Close terminal';
    case 'list':
      return 'List terminal sessions';
    case 'snapshot':
      return 'Capture terminal output';
    default:
      return 'View terminal output';
  }
};

export const TerminalActionTimelinePreview = memo(
  ({
    action,
    command,
    content,
    isError = false,
    isResponse,
    terminalId,
    sessions = [],
  }: TerminalActionTimelinePreviewProps) => {
    const parsed = parseTerminalPreviewContent(content);
    const normalizedCommand = command?.trim().replace(/\s+/g, ' ');
    const requestText = normalizedCommand
      ? `$ ${normalizedCommand}`
      : terminalId
        ? `${formatTerminalAction(action)} · ${terminalId}`
        : formatTerminalAction(action);
    const resultText = parsed.content ?? parsed.status;

    return (
      <div className="min-w-0 overflow-hidden rounded-lg border border-neutral-200 bg-white text-neutral-800">
        <div className="flex items-center gap-1.5 bg-neutral-50 px-2.5 py-1.5">
          <Terminal size={11} className="shrink-0 text-neutral-500" />
          <div className="truncate font-mono text-[10px] leading-4" title={requestText}>
            {requestText}
          </div>
        </div>
        {isResponse ? (
          <div className="border-t border-neutral-200 px-2.5 py-1.5">
            {action === 'list' ? (
              <div className="flex snap-x gap-1.5 overflow-x-auto pb-0.5">
                {sessions.map(session => (
                  <div
                    key={session.id}
                    className="min-w-[132px] max-w-[190px] snap-start rounded-md border border-neutral-200 bg-neutral-50 px-2 py-1.5"
                  >
                    <div className="truncate text-[10px] font-medium" title={session.name}>
                      {session.name}
                    </div>
                    <div
                      className="truncate font-mono text-[8px] text-neutral-500"
                      title={session.id}
                    >
                      {session.id}
                    </div>
                  </div>
                ))}
                {sessions.length === 0 ? (
                  <span className="text-[9px] text-neutral-500">No terminal sessions</span>
                ) : null}
              </div>
            ) : resultText ? (
              <pre className="max-h-[76px] overflow-auto whitespace-pre-wrap break-words font-mono text-[9px] leading-[14px] text-neutral-700">
                {resultText}
              </pre>
            ) : (
              <div className={`text-[9px] ${isError ? 'text-rose-600' : 'text-neutral-500'}`}>
                {isError ? 'Terminal action failed' : 'Complete'}
              </div>
            )}
          </div>
        ) : null}
      </div>
    );
  }
);
TerminalActionTimelinePreview.displayName = 'TerminalActionTimelinePreview';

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

    if (isTimelinePreview && (normalizedExecutedCommand || fallbackContent)) {
      return (
        <div className="min-w-0 space-y-1.5 text-foreground">
          <ToolPreviewHeader icon={<Terminal size={12} />} title={previewTitle} />
          {normalizedExecutedCommand ? (
            <div className="rounded-md border border-neutral-200 bg-neutral-50 px-2 py-1.5 font-mono text-[11px] text-neutral-800">
              <span className="select-none text-neutral-400">$ </span>
              <span className="whitespace-pre-wrap break-words">{normalizedExecutedCommand}</span>
            </div>
          ) : null}
          {fallbackContent ? (
            <pre className="max-h-[72px] overflow-auto whitespace-pre-wrap break-words rounded-md border border-neutral-200 bg-white px-2 py-1.5 font-mono text-[10px] leading-4 text-neutral-700">
              {fallbackContent}
            </pre>
          ) : null}
          {status ? (
            <div className="truncate text-[10px] text-neutral-500" title={status}>
              {status}
            </div>
          ) : null}
        </div>
      );
    }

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
