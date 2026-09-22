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
  status?: string | null;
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
  output?: string | null;
  status?: string | null;
  isError?: boolean;
  isResponse: boolean;
  terminalLabel?: string | null;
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

const stripEchoedTerminalCommand = (output: string, command?: string | null): string => {
  const trimmedOutput = output.trim();
  if (!command) return trimmedOutput;

  for (const echoedCommand of [`$ ${command}`, command]) {
    if (trimmedOutput === echoedCommand) return '';
    if (trimmedOutput.startsWith(`${echoedCommand}\n`)) {
      return trimmedOutput.slice(echoedCommand.length + 1).trimStart();
    }
  }

  return trimmedOutput;
};

export const TerminalActionTimelinePreview = memo(
  ({
    action,
    command,
    output,
    isError = false,
    isResponse,
    terminalLabel,
    sessions = [],
  }: TerminalActionTimelinePreviewProps) => {
    const normalizedCommand = command?.trim().replace(/\s+/g, ' ');
    const requestText = normalizedCommand
      ? `$ ${normalizedCommand}`
      : terminalLabel
        ? action === 'view' || action === 'snapshot'
          ? ''
          : `${formatTerminalAction(action)} · ${terminalLabel}`
        : action === 'view' || action === 'snapshot'
          ? ''
          : formatTerminalAction(action);
    const resultText = output ? stripEchoedTerminalCommand(output, normalizedCommand) : '';
    const terminalBorderClass = isError ? 'border-rose-500/45' : 'border-neutral-800';
    const hasSessionList = isResponse && action === 'list';

    // The audited tool header already identifies view/snapshot actions. When the terminal
    // response has no transcript, rendering terminal chrome produces an unexplained black bar.
    if (!requestText && !resultText && !isError && !hasSessionList) {
      return null;
    }

    return (
      <div
        aria-label={terminalLabel || 'Terminal'}
        className={`min-w-0 overflow-hidden rounded-md border bg-neutral-950 shadow-inner ${terminalBorderClass}`}
      >
        <div className="px-2.5 py-2 font-mono">
          {requestText ? (
            <div className="grid min-w-0 grid-cols-[auto_1fr] items-start text-[10px] leading-4 text-neutral-100">
              {normalizedCommand ? (
                <span
                  className="select-none whitespace-pre pr-1 text-emerald-400"
                  aria-hidden="true"
                >
                  {'$ '}
                </span>
              ) : (
                <Terminal size={11} className="mr-1 mt-0.5 shrink-0 text-neutral-500" />
              )}
              <div
                className="min-w-0 whitespace-pre-wrap break-words text-neutral-100"
                title={requestText}
              >
                {normalizedCommand || requestText}
              </div>
            </div>
          ) : null}
          {isResponse ? (
            <div className={requestText ? 'mt-0.5 pl-[16px]' : undefined}>
              {action === 'list' ? (
                <div className="flex snap-x gap-1.5 overflow-x-auto pb-0.5">
                  {sessions.map(session => (
                    <div
                      key={session.id}
                      className="min-w-[132px] max-w-[190px] snap-start rounded border border-white/10 bg-white/5 px-2 py-1.5"
                    >
                      <div
                        className="truncate text-[10px] font-medium text-neutral-200"
                        title={session.name}
                      >
                        {session.name}
                      </div>
                    </div>
                  ))}
                  {sessions.length === 0 ? (
                    <span className="text-[9px] text-neutral-400">No terminal sessions</span>
                  ) : null}
                </div>
              ) : resultText ? (
                <pre className="max-h-[76px] overflow-auto whitespace-pre-wrap break-words text-[9px] leading-[14px] text-neutral-400">
                  {resultText}
                </pre>
              ) : isError ? (
                <div className={`text-[9px] ${isError ? 'text-rose-300' : 'text-neutral-400'}`}>
                  Terminal action failed
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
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
    status,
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
    const fallbackContent = content?.trim() || undefined;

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
        <div className="py-1 font-mono text-[10px] leading-4 text-neutral-500">
          <span aria-label={previewTitle}>$</span>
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
