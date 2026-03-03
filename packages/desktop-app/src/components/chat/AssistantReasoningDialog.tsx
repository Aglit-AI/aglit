import { useTypedTranslation } from '@/i18n';

import { type Ref, useMemo } from 'react';

import type {
  LiveStream,
  SessionConversation,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { ClipboardList, Sparkles, X } from 'lucide-react';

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
  /** Current pending tool approval */
  pendingToolApproval?: SessionPausedAction | null;
  /** ID of tool currently being approved */
  approvingToolId?: string | null;
  quotaNotice?: {
    label: string;
    onClick: () => void;
  };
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
  pendingToolApproval,
  approvingToolId,
  quotaNotice,
}: AssistantReasoningDialogProps) {
  const { t } = useTypedTranslation();
  const toolCount = useMemo(
    () =>
      messages.reduce(
        (acc, message) => acc + (Array.isArray(message.tools) ? message.tools.length : 0),
        0
      ),
    [messages]
  );
  const stepCount = useMemo(() => messages.length + toolCount, [messages.length, toolCount]);

  const resolvedTimelineClassName =
    timelineClassName ??
    (compact ? 'max-h-[58vh] sm:max-h-[64vh]' : 'max-h-[72vh] sm:max-h-[76vh]');
  const headerTitleClass = compact
    ? 'text-sm font-semibold text-slate-100'
    : 'text-xs font-semibold text-slate-200';
  const badgeClass = compact
    ? 'inline-flex items-center gap-1 rounded-full border border-slate-700/70 bg-slate-900/80 px-2 py-0.5 text-xs font-medium text-slate-200'
    : 'inline-flex items-center gap-1 rounded-full border border-slate-700/70 bg-slate-900/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-300';

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth={compact ? 'xl' : '3xl'}
      showCloseButton={false}
      headerContent={null}
      overlayPaddingClassName="px-2 sm:px-4 pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)]"
      contentClassName="p-0"
      className={
        compact
          ? 'shadow-[0_14px_48px_rgba(0,0,0,0.55)] border border-slate-700/70 bg-slate-950/95'
          : 'shadow-[0_14px_48px_rgba(0,0,0,0.55)] border border-slate-700/70 bg-slate-950/95'
      }
    >
      {/* Header with close button */}
      <div
        className={`flex items-center gap-2 border-b border-slate-800/70 bg-slate-900/50 ${compact ? 'px-4 py-2.5' : 'px-3 py-2'}`}
      >
        <p className={`flex-1 min-w-0 ${headerTitleClass}`}>
          {t('common.assistantReasoningDialog.title')}
        </p>
        <div className="flex items-center gap-1.5">
          <span className={badgeClass}>
            <Sparkles className={`${compact ? 'h-3 w-3' : 'h-2.5 w-2.5'} text-sky-300`} />
            {stepCount}
          </span>
          <span className={badgeClass}>
            <ClipboardList className={`${compact ? 'h-3 w-3' : 'h-2.5 w-2.5'} text-emerald-300`} />
            {toolCount}
          </span>
          {onOpenTodoDialog ? (
            <button
              type="button"
              onClick={onOpenTodoDialog}
              className={`inline-flex items-center justify-center gap-1 rounded-md border border-slate-700/70 bg-slate-900/70 transition-colors hover:border-sky-400/60 hover:text-sky-100 ${
                compact
                  ? 'px-2.5 py-1 text-xs font-semibold text-slate-100'
                  : 'px-2 py-1 text-[10px] font-medium text-slate-200'
              }`}
            >
              <ClipboardList className={compact ? 'h-3.5 w-3.5' : 'h-3 w-3'} />
              {t('common.assistantReasoningDialog.todosAction')}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className={`rounded hover:bg-slate-700/50 text-slate-400 hover:text-slate-200 transition-colors ${compact ? 'p-1.5' : 'p-1'}`}
            aria-label={t('common.assistantReasoningDialog.closeAriaLabel')}
          >
            <X size={compact ? 16 : 14} />
          </button>
        </div>
      </div>

      {quotaNotice ? (
        <button
          type="button"
          onClick={quotaNotice.onClick}
          className={`mx-3 mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-left font-medium text-amber-100 transition hover:border-amber-400/60 hover:bg-amber-500/20 ${
            compact ? 'text-sm' : 'text-xs'
          }`}
        >
          {quotaNotice.label}
        </button>
      ) : null}

      {/* Timeline content */}
      <div className={compact ? 'px-3 py-3' : 'px-3 py-3'}>
        <AssistantReasoningTimeline
          messages={messages}
          formatTimestamp={formatTimestamp}
          scrollRef={scrollRef}
          className={resolvedTimelineClassName}
          liveStreams={liveStreams}
          resolveStreamById={resolveStreamById}
          onToolClick={onToolClick}
          onStreamPreviewClick={onStreamPreviewClick}
          pendingToolApproval={pendingToolApproval}
          approvingToolId={approvingToolId}
        />
      </div>
    </Dialog>
  );
}

export default AssistantReasoningDialog;
