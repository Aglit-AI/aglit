import { type Ref, useMemo } from 'react';

import type { LiveStream, SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';
import { ClipboardList, Clock, Sparkles } from 'lucide-react';

import { Dialog } from '../Dialog';
import AssistantReasoningTimeline from './AssistantReasoningTimeline';

type ReasoningMessage = SessionConversation['messages'][number] & {
  tools?: ToolExecutionRecord[];
};

interface AssistantReasoningDialogProps {
  isOpen: boolean;
  messages: ReasoningMessage[];
  onClose: () => void;
  formatTimestamp: (value: Date) => string;
  liveStreams: LiveStream[];
  resolveStreamById?: (streamId: string) => LiveStream | null;
  onStreamPreviewClick?: (streamId: string, frameTimestamp?: number | null) => void;
  onToolClick?: (tool: ToolExecutionRecord) => void;
  onOpenTodoDialog?: () => void;
  compact?: boolean;
  scrollRef?: Ref<HTMLDivElement | null>;
  timelineClassName?: string;
}

export function AssistantReasoningDialog({
  isOpen,
  messages,
  onClose,
  formatTimestamp,
  liveStreams,
  resolveStreamById,
  onStreamPreviewClick,
  onToolClick,
  onOpenTodoDialog,
  compact = false,
  scrollRef,
  timelineClassName,
}: AssistantReasoningDialogProps) {
  const toolCount = useMemo(
    () =>
      messages.reduce(
        (acc, message) => acc + (Array.isArray(message.tools) ? message.tools.length : 0),
        0
      ),
    [messages]
  );
  const stepCount = useMemo(() => messages.length + toolCount, [messages.length, toolCount]);
  const lastUpdated = useMemo(() => {
    if (!messages.length) return null;
    const last = messages[messages.length - 1];
    if (last.timestamp instanceof Date) return last.timestamp;
    const parsed = new Date(last.timestamp ?? Date.now());
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }, [messages]);

  const resolvedTimelineClassName =
    timelineClassName ??
    (compact ? 'max-h-[58vh] sm:max-h-[64vh]' : 'max-h-[72vh] sm:max-h-[76vh]');

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Assistant reasoning"
      maxWidth={compact ? 'xl' : '4xl'}
      showCloseButton={true}
      overlayPaddingClassName={compact ? 'p-2 sm:p-4' : undefined}
      contentClassName={compact ? 'px-3 sm:px-6 py-3 sm:py-5' : 'px-4 sm:px-7 py-4 sm:py-6'}
      className={
        compact
          ? 'shadow-[0_14px_48px_rgba(0,0,0,0.55)] border border-slate-700/70 bg-slate-950/95'
          : undefined
      }
      headerContent={
        <div className="flex flex-col gap-3 border-b border-slate-800/70 bg-slate-950/90 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-sky-500/10 text-sky-200 p-2 ring-1 ring-sky-400/30">
              <Sparkles className="h-5 w-5 sm:h-5 sm:w-5" />
            </div>
            <div className="space-y-1">
              <p className="text-sm sm:text-base font-semibold text-slate-50">Reasoning feed</p>
              <p className="text-xs text-slate-400">Compact view of thoughts and tools</p>
              <div className="flex flex-wrap gap-2">
                <span className="inline-flex items-center gap-1 rounded-full border border-slate-700/70 bg-slate-900/80 px-2 py-1 text-[11px] font-semibold text-slate-200">
                  <Sparkles className="h-3 w-3 text-sky-300" />
                  {stepCount} {stepCount === 1 ? 'step' : 'steps'}
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-slate-700/70 bg-slate-900/80 px-2 py-1 text-[11px] font-semibold text-slate-200">
                  <ClipboardList className="h-3 w-3 text-emerald-300" />
                  {toolCount} {toolCount === 1 ? 'tool' : 'tools'}
                </span>
                {lastUpdated ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-slate-700/70 bg-slate-900/80 px-2 py-1 text-[11px] font-semibold text-slate-200">
                    <Clock className="h-3 w-3 text-amber-300" />
                    {formatTimestamp(lastUpdated)}
                  </span>
                ) : null}
              </div>
            </div>
          </div>
          {onOpenTodoDialog ? (
            <button
              type="button"
              onClick={onOpenTodoDialog}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700/70 bg-slate-900/70 px-3 py-1.5 text-xs font-semibold text-slate-100 transition-colors hover:border-sky-400/60 hover:text-sky-100"
            >
              <ClipboardList className="h-4 w-4" />
              View todos
            </button>
          ) : null}
        </div>
      }
    >
      <AssistantReasoningTimeline
        messages={messages}
        formatTimestamp={formatTimestamp}
        scrollRef={scrollRef}
        className={resolvedTimelineClassName}
        liveStreams={liveStreams}
        resolveStreamById={resolveStreamById}
        onToolClick={onToolClick}
        onStreamPreviewClick={onStreamPreviewClick}
      />
    </Dialog>
  );
}

export default AssistantReasoningDialog;
