import type { SessionResourceScope } from './live-stream/SessionResourceLink';
import { useTypedTranslation } from '@/i18n';

import { type Ref, useMemo } from 'react';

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

interface AssistantReasoningDialogProps {
  isOpen: boolean;
  messages: ReasoningMessage[];
  fallbackToolExecutions?: ToolExecutionRecord[];
  onClose: () => void;
  formatTimestamp: (value: Date) => string;
  sessionId?: string | null;
  resourceScopeForMessage?: (sourceSessionId?: string) => SessionResourceScope | undefined;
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
  resourceScopeForMessage,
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
    [timelineClassName, 'h-full !max-h-none min-h-0 overscroll-contain'].filter(Boolean).join(' ');
  const headerTitleClass = compact
    ? 'text-sm font-semibold text-[var(--aglit-color-text)]'
    : 'text-xs font-semibold text-[var(--aglit-color-text)]';
  const badgeClass = compact
    ? 'inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-xs font-medium text-[var(--aglit-color-secondary)]'
    : 'inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-neutral-50 px-1.5 py-0.5 text-[10px] font-medium text-[var(--aglit-color-secondary)]';

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth={compact ? 'xl' : '3xl'}
      showCloseButton={false}
      headerContent={(
      <div
        className={`flex items-center gap-2 border-b border-[var(--aglit-line-soft)] bg-transparent ${compact ? 'px-4 py-2.5' : 'px-3 py-2'}`}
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
              className={`inline-flex items-center justify-center gap-1 rounded-md border border-[var(--aglit-line-soft)] bg-transparent text-neutral-800 transition-colors hover:bg-neutral-50 ${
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
            className={`rounded-full border border-[var(--aglit-line-soft)] bg-transparent text-[var(--aglit-color-secondary)] transition-colors hover:bg-neutral-50 ${compact ? 'p-1.5' : 'p-1'}`}
            aria-label={t('common.assistantReasoningDialog.closeAriaLabel')}
          >
            <X size={compact ? 16 : 14} />
          </button>
        </div>
      </div>
      )}
      contentScrollable={false}
      contentClassName="flex min-h-0 flex-1 flex-col p-0"
      className="text-[var(--aglit-color-text)]"

    >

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
      <div className="min-h-0 flex-1 px-3 py-3">
        {isOpen ? (
          <AssistantReasoningTimeline
            messages={messages}
            fallbackToolExecutions={fallbackToolExecutions}
            formatTimestamp={formatTimestamp}
            sessionId={sessionId}
            resourceScopeForMessage={resourceScopeForMessage}
            scrollRef={scrollRef}
            className={resolvedTimelineClassName}
            onToolClick={onToolClick}
            onStreamPreviewClick={onStreamPreviewClick}
            pendingToolApproval={pendingToolApproval}
            approvingToolId={approvingToolId}
          />
        ) : null}
      </div>
    </Dialog>
  );
}

export default AssistantReasoningDialog;
