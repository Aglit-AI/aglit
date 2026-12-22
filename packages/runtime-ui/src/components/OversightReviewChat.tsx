import { NotificationActions } from './notifications/NotificationActions';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import type { Task } from '@aglit-ai/types';
import { RuntimeAPI, type SendMessageAttachmentInput } from '../api/runtime-api';
import { useTaskQueryIdentity } from '../hooks/useTaskQueryIdentity';
import { useUpdateTask } from '../hooks/useTasks';
import { playHaptic } from '../utils/haptics';
import { CompletionProofGallery } from './tasks/InlineCompletionProof';
import { completionProofs } from './tasks/completionProofPreference';
import { executeTool } from '../hooks/useToolsAPI';
import { ChatScreenStage, clearCardDraft, notificationComposerClass, notificationComposerProps, notificationMessageClass, readComposerAttachments, type StageChrome, useCardDraft } from './notifications/ChatScreenStage';
import { ChatInputPanel } from './chat/shared/ChatInputPanel';
import { ChatMessageSender } from './chat/text/TextMessageItem';
import { useNotificationOriginalAsk } from './notifications/NotificationOriginalAsk';
import { useAttachmentStorageKey } from '../stores/attachmentStore';
import type { ReviewChat, SendNotificationAction } from './approvalOversightModel';
import { readFreshReviewTodos } from './chat/dialog/useChatTodo';
import { useTaskMoreActions } from './notifications/TaskMoreActions';
import { hasReviewableTodos, taskReviewCompletion } from './tasks/taskStatus';
import { glassButtonClass, glassPrimaryClass } from './glass/LiquidGlass';

const changeRequest = (reason: string) => [
  'I reviewed your results and they are not right yet.',
  '',
  reason,
  '',
  'Reopen or add to-dos for this, fix it, verify it in the real product, and mark each to-do done with new proof.',
].join('\n');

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
  const [completionSaved, setCompletionSaved] = useState(false);
  const completionTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(completionTimer.current), []);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<{ text: string; id: string } | null>(null);
  const attachmentKey = useAttachmentStorageKey(`notification-${sessionId}`, deviceId);
  const reviewMutation = useUpdateTask(deviceId ? { deviceId } : undefined);

  const agentName = useNotificationOriginalAsk(row).data?.agentName;
  const readReviewTodos = async (signal: AbortSignal) => {
    if (!taskId) throw new Error('Task identity is unavailable.');
    const taskResult = await executeTool({ toolName: 'p1_task', args: { action: 'get', taskId }, deviceId, employeeId, sessionId,
      signal, persistExecution: false, x_aglit_ai_tool_reason: 'Check the task is still waiting for review' });
    if (!taskResult.success || taskResult.isError || taskResult.deferred) throw new Error('Task status could not be checked.');
    const task = taskResult.data?.task as Task | undefined;
    if (!task || task.id !== taskId) throw new Error('Task identity could not be checked.');
    if (task.status !== 'ready_for_review') return null;
    const taskSessionId = task.chatTarget?.sessionId ?? task.chatSessionId;
    if (taskSessionId && taskSessionId !== sessionId) return null;
    return readFreshReviewTodos({ deviceId, employeeId, sessionId, signal });
  };
  // Bound both reads together. Desktop IPC can outlive cancellation, so also
  // stop waiting locally. Never race or replay the completion write.
  const checkReview = async (parent?: AbortSignal) => {
    // Cold cross-device reads can take over 30 seconds for the pair.
    const deadline = AbortSignal.timeout(60_000);
    const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
    signal.throwIfAborted();
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(new Error('The review check was interrupted. Try again.'));
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      return await Promise.race([readReviewTodos(signal), cancelled]);
    } finally {
      signal.removeEventListener('abort', abort);
    }
  };
  const todos = useQuery({
    queryKey: ['notification-review-todos', identity.key, deviceId, employeeId, taskId, sessionId, row.raisedAt],
    enabled: identity.ready && Boolean(taskId), refetchOnMount: 'always',
    // A computer restarting for an update drops the read; one retry rides that out.
    retry: 1, retryDelay: 3_000,
    queryFn: async ({ signal }) => {
      try {
        return await checkReview(signal);
      } catch (failure) {
        if (!signal.aborted) {
          console.warn('[OversightReviewChat] Review check failed', {
            taskId, sessionId, employeeId, deviceId,
            error: failure instanceof Error ? failure.message : String(failure),
          });
        }
        throw failure;
      }
    },
  });
  // Only a read made for this card may dismiss it as no longer in review.
  const freshTodoItems = identity.ready && todos.isFetchedAfterMount && !todos.isFetching && !todos.isError ? todos.data : undefined;
  // Keep the last result on screen while it is checked again (returning to the card, window focus,
  // a failed re-read). Complete and Request changes check the task again before they act.
  const todoItems = identity.ready ? todos.data : undefined;
  const checklist = (todoItems ?? []).filter(item => !item.type || item.type === 'todo');
  const completed = checklist.filter(item => item.status === 'completed');
  const unfinished = checklist.filter(item => item.status === 'pending' || item.status === 'in_progress');
  const proofs = completionProofs(checklist);
  const reviewable = hasReviewableTodos(checklist);
  const freshReviewable = hasReviewableTodos((freshTodoItems ?? []).filter(item => !item.type || item.type === 'todo'));
  const todosKnown = freshTodoItems !== undefined;
  useEffect(() => {
    if (todosKnown && !freshReviewable && !sending && !completionSaved) onUnavailable?.();
  }, [todosKnown, freshReviewable, sending, completionSaved, onUnavailable]);

  const busy = sending || reviewMutation.isPending;
  const canDecide = Boolean(taskId && reviewable);
  const showDecisions = Boolean(canDecide || completionSaved);
  const more = useTaskMoreActions({
    row, disabled: busy, taskActionsDisabled: !showDecisions, onSend, onResolved: onCompleted, onDismissNotification,
  });
  const reviewOpen = async () => {
    const items = await checkReview();
    return items !== null && hasReviewableTodos(items);
  };
  const stillInReview = async () => {
    if (await reviewOpen()) return true;
    setNotice('This task is no longer ready for review.');
    window.setTimeout(onCompleted, 1_200);
    return false;
  };
  // Complete accepts the work and the card moves on; no rating is asked for here.
  const complete = async () => {
    if (!taskId || busy || completionSaved) return;
    const completeTask = async () => {
      const task = await reviewMutation.mutateAsync({ taskId, employeeId, deviceId: deviceId || undefined, updates: taskReviewCompletion });
      if (task.id !== taskId || (task.status !== 'completed' && task.status !== 'cancelled')) {
        throw new Error('Task completion could not be confirmed.');
      }
      clearCardDraft(draftKey);
    };
    if (onSend) {
      onSend(async () => { if (await reviewOpen()) await completeTask(); }, 'Completion failed');
      return;
    }
    setSending(true);
    setError('');
    try {
      if (!(await stillInReview())) return;
      await completeTask();
      setCompletionSaved(true);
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
    {todos.isError && !todoItems && <div className="flex items-center gap-2">
      <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">Couldn’t verify the task and its to-dos.</p>
      <button type="button" className={glassButtonClass} disabled={todos.isFetching || busy}
        onClick={() => void todos.refetch()}>Retry</button>
    </div>}
    <NotificationActions>
    {(showDecisions || onDismissNotification) && <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-end gap-2">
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
