import { NotificationActions } from './notifications/NotificationActions';
import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { RuntimeAPI, runtimeAPI, type SendMessageAttachmentInput } from '../api/runtime-api';
import { p1_todoTools } from '../generated/tool-client';
import { useTaskQueryIdentity } from '../hooks/useTaskQueryIdentity';
import { useUpdateTask } from '../hooks/useTasks';
import { playHaptic } from '../utils/haptics';
import { readHumanTaskCompletion } from '../utils/persistedTaskTitle';
import { CompletionProofGallery } from './tasks/InlineCompletionProof';
import { completionProofs } from './tasks/completionProofPreference';
import { executeTool } from '../hooks/useToolsAPI';
import { ChatScreenStage, clearCardDraft, notificationComposerClass, notificationComposerProps, notificationMessageClass, readComposerAttachments, type StageChrome, useCardDraft } from './notifications/ChatScreenStage';
import { ChatInputPanel } from './chat/shared/ChatInputPanel';
import { ChatMessageSender, MessageItem, type AssistantChainMessage } from './chat/text/TextMessageItem';
import { getPersistedMessageSpeaker } from './chat/text/messageAuthor';
import { useAttachmentStorageKey } from '../stores/attachmentStore';
import type { ReviewChat, SendNotificationAction } from './approvalOversightModel';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { useTaskMoreActions } from './notifications/TaskMoreActions';
import { hasReviewableTodos, humanReviewCompletion } from './tasks/taskStatus';
import { glassButtonClass, glassPrimaryClass } from './glass/LiquidGlass';

const changeRequest = (reason: string) => [
  'I reviewed your results and they are not right yet.',
  '',
  reason,
  '',
  'Reopen or add to-dos for this, fix it, verify it in the real product, and mark each to-do done with new proof.',
].join('\n');

function isOriginalUserPrompt(message: AssistantChainMessage) {
  if (message.role !== 'user' || message.hidden) return false;
  const speaker = getPersistedMessageSpeaker(message);
  const { source, sourceDetail } = message.metadata ?? {};
  return speaker?.kind !== 'agent' && speaker?.kind !== 'system' &&
    !(source === 'p1_chat' && sourceDetail === 'background_task_execution') &&
    source !== 'pending_todo_automation' && source !== 'task_message' && source !== 'task_lifecycle' &&
    source !== 'tool_rejection_reason' && source !== 'agent_tool_withdrawal' && source !== 'user_tool_execution' &&
    !(typeof message.content === 'string' && /^Hint:\s/.test(message.content));
}

async function readReviewTimeline({ deviceId, employeeId, sessionId }: ReviewChat, signal: AbortSignal) {
  let messageOffset = 0;
  let messageCursor: string | undefined;
  let originalMessage: AssistantChainMessage | undefined;
  for (;;) {
    const { success, conversation } = await runtimeAPI.instance.getChat(sessionId, employeeId, {
      includeMessages: true, includeToolExecutions: false, messageLimit: 50, messageOffset, messageCursor,
    }, deviceId, { signal, revalidateAuthorization: true, notificationRead: true, timeoutMs: 10_000 });
    if (success === false || !conversation || conversation.id !== sessionId ||
        conversation.employeeId !== employeeId || conversation.sessionContext?.deviceId !== deviceId) {
      throw new Error('The original chat could not be verified.');
    }
    originalMessage = conversation.messages.find(isOriginalUserPrompt) ?? originalMessage;
    const { hasOlderMessages, nextMessageCursor, nextMessageOffset } = conversation.sessionContext;
    if (!hasOlderMessages) return { conversation, originalMessage };
    if (nextMessageCursor && nextMessageCursor !== messageCursor ||
        !nextMessageCursor && typeof nextMessageOffset === 'number' && nextMessageOffset > messageOffset) {
      messageCursor = nextMessageCursor ?? undefined;
      messageOffset = nextMessageOffset ?? messageOffset + conversation.messages.length;
    } else {
      throw new Error('The original chat could not be loaded.');
    }
  }
}

const formatReviewTimestamp = (date: Date) => date.toLocaleString();

/**
 * One Ready for Review task with the employee's summary. Complete accepts the
 * work and moves on; the chat input sends what should change back to the chat.
 * Both first check that the task is still open.
 */
export function OversightReviewChat({ row, chrome = {}, onCompleted, onUnavailable, onSend, onDismissNotification }: {
  row: ReviewChat;
  chrome?: StageChrome;
  onCompleted: () => void;
  onUnavailable?: () => void;
  onDismissNotification?: () => void;
  /** Sends behind the next card instead of waiting here. */
  onSend?: SendNotificationAction;
}) {
  const { deviceId, employeeId, sessionId, taskId } = row;
  const identity = useTaskQueryIdentity(deviceId);
  const draftKey = `review:${row.sessionId}`;
  const [reason, setReason] = useCardDraft(draftKey);
  // The composer stays out of the way until the person asks for changes; a saved draft reopens it.
  const [changesOpen, setChangesOpen] = useState(() => Boolean(reason));
  const changesInputRef = useRef<HTMLDivElement>(null);
  const [sending, setSending] = useState(false);
  const [completedAt, setCompletedAt] = useState<string>();
  const completionTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(completionTimer.current), []);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<{ text: string; id: string } | null>(null);
  const attachmentKey = useAttachmentStorageKey(`notification-${sessionId}`, deviceId);
  const reviewMutation = useUpdateTask(deviceId ? { deviceId } : undefined);

  const timeline = useQuery({
    queryKey: ['notification-review-timeline', identity.key, deviceId, employeeId, sessionId],
    enabled: identity.ready, staleTime: 60_000, retry: false,
    queryFn: ({ signal }) => readReviewTimeline(row, signal),
  }).data;
  const originalMessage = timeline?.originalMessage;
  const agentName = timeline?.conversation.agentName?.trim();
  const projectedTodos = useMemo(() => Array.isArray(row.todos) ? normalizeTodos(row.todos) : undefined, [row.todos]);
  const todos = useQuery({
    queryKey: ['notification-review-todos', identity.key, deviceId, employeeId, sessionId],
    enabled: identity.ready && !projectedTodos, staleTime: 30_000, retry: false,
    queryFn: async () => {
      const result = await p1_todoTools.todo({ action: 'view' }, 'Load session todos for review', {
        deviceId, employeeId, sessionId, source: 'user', userInitiated: true, persistExecution: false,
      });
      const data = result.success && result.data ? result.data as { todos?: unknown; items?: unknown } : null;
      const raw = Array.isArray(data?.todos) ? data.todos : data?.items;
      if (!Array.isArray(raw)) throw new Error('To-dos could not be loaded.');
      return normalizeTodos(raw);
    },
  });
  const todoItems = todos.data ?? projectedTodos;
  const checklist = (todoItems ?? []).filter(item => !item.type || item.type === 'todo');
  const completed = checklist.filter(item => item.status === 'completed');
  const unfinished = checklist.filter(item => item.status === 'pending' || item.status === 'in_progress');
  const proofs = completionProofs(checklist);
  const reviewable = hasReviewableTodos(checklist);
  const todosKnown = Boolean(todoItems);
  useEffect(() => {
    if (todosKnown && !reviewable && !sending && !completedAt) onUnavailable?.();
  }, [todosKnown, reviewable, sending, completedAt, onUnavailable]);

  const busy = sending || reviewMutation.isPending;
  const canDecide = Boolean(taskId && reviewable);
  const showDecisions = Boolean(canDecide || completedAt);
  const more = useTaskMoreActions({
    row, disabled: busy, taskActionsDisabled: !showDecisions, onSend, onResolved: onCompleted, onDismissNotification,
  });
  /** False when a teammate already completed or cancelled this task. */
  const reviewOpen = async () => {
    if (!taskId) return false;
    const result = await executeTool({ toolName: 'p1_task', args: { action: 'get', taskId }, deviceId, employeeId, sessionId,
      persistExecution: false, x_aglit_ai_tool_reason: 'Check the task is still waiting for review' })
      .catch(() => null);
    const data = result?.success && result.data && typeof result.data === 'object' ? result.data as { task?: { status?: string } } : null;
    const status = data?.task?.status;
    return status !== 'completed' && status !== 'cancelled';
  };
  const stillInReview = async () => {
    if (await reviewOpen()) return true;
    setNotice('Someone already reviewed this task.');
    window.setTimeout(onCompleted, 1_200);
    return false;
  };
  // Complete accepts the work and the card moves on; no rating is asked for here.
  const complete = async () => {
    if (!taskId || busy || completedAt) return;
    const completeTask = async () => {
      const task = await reviewMutation.mutateAsync({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion });
      if (task.id !== taskId || (task.status !== 'completed' && task.status !== 'cancelled')) {
        throw new Error('Task completion could not be confirmed.');
      }
      clearCardDraft(draftKey);
      return task;
    };
    if (onSend) {
      onSend(async () => { if (await reviewOpen()) await completeTask(); }, 'Completion failed');
      return;
    }
    setSending(true);
    setError('');
    try {
      if (!(await stillInReview())) return;
      setCompletedAt(readHumanTaskCompletion(await completeTask()));
      playHaptic('success');
      completionTimer.current = window.setTimeout(onCompleted, 600);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The task could not be completed.');
      setSending(false);
    }
  };
  const sendChanges = async () => {
    const text = reason.trim();
    if (busy) return;
    const files = await readComposerAttachments(attachmentKey);
    if (!text && !files.attachments.length) return;
    const attachments: SendMessageAttachmentInput[] = files.attachments;
    const message = changeRequest(text);
    if (request.current?.text !== message) request.current = { text: message, id: crypto.randomUUID() };
    const submission = request.current;
    if (onSend) {
      playHaptic('warning');
      files.clear();
      onSend(async () => {
        if (!(await reviewOpen())) return;
        const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
        const result = await client.sendMessage(message, employeeId, sessionId, { deviceId, clientMessageId: submission.id, attachments });
        if (!result.success || result.sessionId !== sessionId) throw new Error('The change request could not be confirmed.');
        clearCardDraft(draftKey);
      });
      return;
    }
    setSending(true);
    setError('');
    try {
      if (!(await stillInReview())) return;
      const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
      const result = await client.sendMessage(message, employeeId, sessionId, { deviceId, clientMessageId: submission.id, attachments });
      if (!result.success || result.sessionId !== sessionId) throw new Error('The change request could not be confirmed.');
      request.current = null;
      files.clear();
      setReason('');
      playHaptic('warning');
      onCompleted();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The change request could not be sent.');
    } finally {
      setSending(false);
    }
  };
  const scope = { deviceId, employeeId, sessionId };

  const card = <>
    {chrome.header}
    {timeline && originalMessage && <div data-swipe-ignore className="min-w-0">
      <MessageItem deviceId={deviceId} session={timeline.conversation}
        item={{ data: originalMessage, timestamp: new Date(originalMessage.timestamp) }} index={0}
        latestAssistantMessage={null} collapsedMessages={{}} onToggleMessageCollapsed={() => undefined}
        formatTimestamp={formatReviewTimestamp} isSessionActive={false} wasSessionManuallyStopped={false} />
    </div>}
    <div data-swipe-ignore className={notificationMessageClass}>
      {agentName && <ChatMessageSender role="assistant" name={agentName} />}
      {todoItems ? <>
        <p><strong>Done:</strong> {completed.length === 0 ? 'No to-dos marked complete.' :
          completed.slice(0, 2).map(item => item.completionSummary || item.content).join('; ')}</p>
        <p><strong>Left:</strong> {unfinished.length === 0 ? 'No unfinished to-dos.' :
          unfinished.slice(0, 2).map(item => item.content).join('; ')}
          {unfinished.length > 2 && `; ${unfinished.length - 2} more`}</p>
        {canDecide && <p><strong>Needed from you:</strong> Review the result.</p>}
      </> : !todos.isError && <p role="status">Loading to-do status…</p>}
      {proofs.length > 0 && <CompletionProofGallery proofs={proofs} deviceId={deviceId} employeeId={employeeId} />}
    </div>
    {todos.isError && !todoItems && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">To-dos could not be loaded.</p>}
    <NotificationActions>
    {(showDecisions || onDismissNotification) && <div className="space-y-2">
      <div className="flex items-center justify-end gap-2">
        <div className="mr-auto">{more.trigger}</div>
        {showDecisions && <>
          <button type="button" disabled={busy} aria-expanded={changesOpen} onClick={() => {
            if (changesOpen) {
              setChangesOpen(false);
              return;
            }
            flushSync(() => setChangesOpen(true));
            changesInputRef.current?.focus();
          }}
            className={`${glassButtonClass} shrink-0`}>
            Request changes
          </button>
          <button type="button" disabled={busy} onClick={complete} className={`${glassButtonClass} ${glassPrimaryClass} shrink-0`}>
            Mark Complete
          </button>
        </>}
      </div>
      {more.panel}
      {showDecisions && changesOpen && <div data-swipe-ignore className={notificationComposerClass}><ChatInputPanel {...notificationComposerProps} sessionId={sessionId}
        inputRef={changesInputRef}
        attachmentStorageKey={attachmentKey} followUpMessage={reason} onMessageChange={setReason}
        onSendClick={() => void sendChanges()}
        followUpDisabled={busy} isLoadingOverride={busy}
        placeholder="What should change?" /></div>}
    </div>}
    {notice && <p role="status" className="text-xs font-medium text-[var(--aglit-color-secondary)]">{notice}</p>}
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
    </NotificationActions>
  </>;

  return <ChatScreenStage scope={scope} top={chrome.top} card={card} cardOnly />;
}
