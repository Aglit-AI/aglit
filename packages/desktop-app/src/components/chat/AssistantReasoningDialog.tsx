import { useTypedTranslation } from '@/i18n';

import { type Ref, useEffect, useMemo, useState } from 'react';

import type {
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

const INITIAL_TIMELINE_ROW_LIMIT = 24;
const TIMELINE_ROW_CHUNK_SIZE = 32;
const TIMELINE_ROW_CHUNK_DELAY_MS = 80;

interface AssistantReasoningDialogProps {
  isOpen: boolean;
  messages: ReasoningMessage[];
  fallbackToolExecutions?: ToolExecutionRecord[];
  onClose: () => void;
  formatTimestamp: (value: Date) => string;
  sessionId?: string | null;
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
  sessionId = null,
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
  const [isTimelineReady, setIsTimelineReady] = useState(false);
  const [timelineRowLimit, setTimelineRowLimit] = useState(INITIAL_TIMELINE_ROW_LIMIT);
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
    timelineClassName ?? (compact ? 'max-h-[70vh]' : 'max-h-[78vh] sm:max-h-[82vh]');
  const headerTitleClass = compact
    ? 'text-sm font-semibold text-neutral-950'
    : 'text-xs font-semibold text-neutral-950';
  const badgeClass = compact
    ? 'inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-xs font-medium text-neutral-700'
    : 'inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 text-[10px] font-medium text-neutral-700';

  useEffect(() => {
    if (!isOpen) {
      setIsTimelineReady(false);
      setTimelineRowLimit(INITIAL_TIMELINE_ROW_LIMIT);
      return;
    }

    let timeoutId: number | null = null;
    const rafId = requestAnimationFrame(() => {
      timeoutId = window.setTimeout(() => {
        setIsTimelineReady(true);
      }, 0);
    });

    return () => {
      cancelAnimationFrame(rafId);
      if (timeoutId != null) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !isTimelineReady) {
      return;
    }

    const totalRows = messages.reduce(
      (count, message) => count + 1 + (Array.isArray(message.tools) ? message.tools.length : 0),
      fallbackToolExecutions.length
    );
    if (timelineRowLimit >= totalRows) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setTimelineRowLimit(current => Math.min(current + TIMELINE_ROW_CHUNK_SIZE, totalRows));
    }, TIMELINE_ROW_CHUNK_DELAY_MS);

    return () => window.clearTimeout(timeoutId);
  }, [fallbackToolExecutions.length, isOpen, isTimelineReady, messages, timelineRowLimit]);

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth={compact ? 'xl' : '3xl'}
      showCloseButton={false}
      headerContent={null}
      overlayPaddingClassName="px-2 sm:px-4 pt-[calc(env(safe-area-inset-top)+0.5rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)]"
      contentClassName="p-0"
      className="overflow-hidden rounded-[22px] border border-neutral-200 bg-white text-neutral-950 shadow-[0_24px_60px_-34px_rgba(15,23,42,0.42)]"
    >
      {/* Header with close button */}
      <div
        className={`flex items-center gap-2 border-b border-neutral-200 bg-white ${compact ? 'px-4 py-2.5' : 'px-3 py-2'}`}
      >
        <p className={`flex-1 min-w-0 ${headerTitleClass}`}>
          {t('common.assistantReasoningDialog.title')}
        </p>
        <div className="flex items-center gap-1.5">
          <span className={badgeClass}>
            <Sparkles className={`${compact ? 'h-3 w-3' : 'h-2.5 w-2.5'} text-neutral-600`} />
            {stepCount}
          </span>
          <span className={badgeClass}>
            <ClipboardList className={`${compact ? 'h-3 w-3' : 'h-2.5 w-2.5'} text-neutral-600`} />
            {toolCount}
          </span>
          {onOpenTodoDialog ? (
            <button
              type="button"
              onClick={onOpenTodoDialog}
              className={`inline-flex items-center justify-center gap-1 rounded-md border border-neutral-200 bg-white text-neutral-800 transition-colors hover:bg-neutral-50 ${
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
            className={`rounded-full border border-neutral-200 bg-white text-neutral-700 transition-colors hover:bg-neutral-50 ${compact ? 'p-1.5' : 'p-1'}`}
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
          className={`mx-3 mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-left font-medium text-amber-900 transition hover:bg-amber-100 ${
            compact ? 'text-sm' : 'text-xs'
          }`}
        >
          {quotaNotice.label}
        </button>
      ) : null}

      {/* Timeline content */}
      <div className={compact ? 'px-3 py-3' : 'px-3 py-3'}>
        {isTimelineReady ? (
          <AssistantReasoningTimeline
            messages={messages}
            fallbackToolExecutions={fallbackToolExecutions}
            maxRows={timelineRowLimit}
            formatTimestamp={formatTimestamp}
            sessionId={sessionId}
            scrollRef={scrollRef}
            className={resolvedTimelineClassName}
            onToolClick={onToolClick}
            onStreamPreviewClick={onStreamPreviewClick}
            pendingToolApproval={pendingToolApproval}
            approvingToolId={approvingToolId}
          />
        ) : (
          <div className={`${resolvedTimelineClassName} overflow-y-auto pr-1`}>
            <div className="rounded-[18px] border border-neutral-200 bg-white px-6 py-4 text-sm text-neutral-700 shadow-sm">
              Loading reasoning...
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

export default AssistantReasoningDialog;
