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
  fallbackToolExecutions?: ToolExecutionRecord[];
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
  fallbackToolExecutions = [],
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
    ? 'text-sm font-semibold text-slate-50'
    : 'text-xs font-semibold text-slate-100';
  const badgeClass = compact
    ? 'inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.06] px-2 py-0.5 text-xs font-medium text-slate-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-[12px]'
    : 'inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-slate-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-[12px]';

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth={compact ? 'xl' : '3xl'}
      showCloseButton={false}
      headerContent={null}
      overlayPaddingClassName="px-2 sm:px-4 pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)]"
      contentClassName="p-0"
      className="overflow-hidden rounded-[22px] border border-white/10 bg-[linear-gradient(135deg,rgba(15,23,42,0.36),rgba(15,23,42,0.18))] shadow-[0_24px_60px_-34px_rgba(2,6,23,0.92),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-[20px]"
    >
      {/* Header with close button */}
      <div
        className={`flex items-center gap-2 border-b border-white/10 bg-[linear-gradient(180deg,rgba(15,23,42,0.52),rgba(2,6,23,0.42))] ${compact ? 'px-4 py-2.5' : 'px-3 py-2'}`}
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
              className={`inline-flex items-center justify-center gap-1 rounded-md border border-white/10 bg-white/[0.05] text-slate-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-[12px] transition-colors hover:border-sky-300/30 hover:bg-sky-300/10 hover:text-sky-100 ${
                compact ? 'px-2.5 py-1 text-xs font-semibold' : 'px-2 py-1 text-[10px] font-medium'
              }`}
            >
              <ClipboardList className={compact ? 'h-3.5 w-3.5' : 'h-3 w-3'} />
              {t('common.assistantReasoningDialog.todosAction')}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            className={`rounded-full border border-white/10 bg-white/[0.05] text-slate-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-[12px] transition-colors hover:border-slate-200/30 hover:bg-white/[0.1] hover:text-slate-100 ${compact ? 'p-1.5' : 'p-1'}`}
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
          className={`mx-3 mt-2 rounded-lg border border-amber-300/25 bg-amber-300/10 px-3 py-2 text-left font-medium text-amber-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] backdrop-blur-[12px] transition hover:border-amber-200/45 hover:bg-amber-300/15 ${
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
          fallbackToolExecutions={fallbackToolExecutions}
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
