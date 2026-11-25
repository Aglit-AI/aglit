import { useEffect, useMemo, useRef, useState } from 'react';
import { useNotificationTodo } from './notifications/ChatTodoButton';
import { useQuery } from '@tanstack/react-query';
import { RuntimeAPI, runtimeAPI, type SendMessageAttachmentInput } from '../api/runtime-api';
import { p1_todoTools } from '../generated/tool-client';
import { useTaskQueryIdentity } from '../hooks/useTaskQueryIdentity';
import { useUpdateTask } from '../hooks/useTasks';
import { playHaptic } from '../utils/haptics';
import MarkdownRenderer from './MarkdownRenderer';
import { executeTool } from '../hooks/useToolsAPI';
import { ChatScreenStage, clearCardDraft, notificationComposerClass, notificationComposerProps, notificationMessageClass, readComposerAttachments, type StageChrome, useCardDraft } from './notifications/ChatScreenStage';
import { ChatInputPanel } from './chat/shared/ChatInputPanel';
import { useAttachmentStorageKey } from '../stores/attachmentStore';
import type { ReviewChat } from './approvalOversightModel';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { resolveMessageContentText } from './chat/text/TextMessageItem';
import { hasReviewableTodos, humanReviewCompletion } from './tasks/taskStatus';
import { ReviewRating, ReviewVerify, ratingNote } from './tasks/TaskReviewCompletion';

const changeRequest = (reason: string) => [
  'I reviewed your results and they are not right yet.',
  '',
  reason,
  '',
  'Reopen or add to-dos for this, fix it, verify it in the real product, and mark each to-do done with new proof.',
].join('\n');

/**
 * One Ready for Review task with the employee's summary. Complete accepts the
 * work, then a thumbs up or down rates it and moves on; the chat input sends what
 * should change back to the chat. Both first check that the task is still open.
 */
export function OversightReviewChat({ row, chrome = {}, onCompleted, onUnavailable, onSend }: {
  row: ReviewChat;
  chrome?: StageChrome;
  onCompleted: () => void;
  onUnavailable?: () => void;
  /** Sends behind the next card instead of waiting here. */
  onSend?: (task: () => Promise<void>) => void;
}) {
  const todo = useNotificationTodo(row);
  const { deviceId, employeeId, sessionId, taskId } = row;
  const identity = useTaskQueryIdentity(deviceId);
  const draftKey = `review:${row.sessionId}`;
  const [reason, setReason] = useCardDraft(draftKey);
  // Complete runs at once; the rating that follows waits for it, then moves to the next card.
  const completion = useRef<Promise<boolean> | null>(null);
  const [verified, setVerified] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<{ text: string; id: string } | null>(null);
  const attachmentKey = useAttachmentStorageKey(`notification-${sessionId}`, deviceId);
  const reviewMutation = useUpdateTask(deviceId ? { deviceId } : undefined);

  // The computer sends the summary and to-dos with its inventory; read them only
  // when it did not (older computer, slow read) or cut the summary short.
  const projectedReply = row.lastReplyTruncated ? undefined : row.lastReply;
  const projectedTodos = useMemo(() => Array.isArray(row.todos) ? normalizeTodos(row.todos) : undefined, [row.todos]);
  const lastMessage = useQuery({
    queryKey: ['notification-review-last-message', identity.key, deviceId, employeeId, sessionId],
    enabled: identity.ready && projectedReply === undefined, staleTime: 30_000, retry: false,
    queryFn: async ({ signal }) => {
      const response = await runtimeAPI.instance.getChat(sessionId, employeeId,
        { includeMessages: true, includeToolExecutions: false, messageLimit: 20, messageOffset: 0 }, deviceId,
        { revalidateAuthorization: true, signal, timeoutMs: 10_000 });
      const conversation = response.conversation;
      if (response.success === false || !conversation || conversation.id !== sessionId) throw new Error('The chat could not be loaded.');
      const messages = conversation.messages ?? [];
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        const text = message?.role === 'assistant' ? resolveMessageContentText(message.content).trim() : '';
        if (text) return text;
      }
      return '';
    },
  });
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
  const replyText = lastMessage.data ?? projectedReply ?? (lastMessage.isError ? undefined : row.lastReply);
  const replyPending = replyText === undefined && lastMessage.isPending;
  const replyFailed = replyText === undefined && lastMessage.isError;
  const checklist = (todoItems ?? []).filter(item => !item.type || item.type === 'todo');
  const reviewable = hasReviewableTodos(checklist);
  const todosKnown = Boolean(todoItems);
  useEffect(() => {
    if (todosKnown && !reviewable) onUnavailable?.();
  }, [todosKnown, reviewable, onUnavailable]);

  const busy = sending || reviewMutation.isPending;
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
  const complete = () => {
    if (!taskId || busy || completion.current) return;
    playHaptic('success');
    setError('');
    setVerified(true);
    const done = (async () => {
      if (!(await reviewOpen())) return false;
      await reviewMutation.mutateAsync({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion });
      return true;
    })();
    completion.current = done;
    done.catch(failure => {
      completion.current = null;
      setVerified(false);
      setError(failure instanceof Error ? failure.message : 'The task could not be completed.');
    });
  };
  const rate = (good: boolean) => {
    const done = completion.current;
    if (!taskId || !done) return;
    const work = async () => {
      if (!(await done)) return;
      await reviewMutation.mutateAsync({ taskId, employeeId, deviceId: deviceId || undefined,
        updates: { resolutionNote: ratingNote(good) } } as Parameters<typeof reviewMutation.mutateAsync>[0]);
      clearCardDraft(draftKey);
    };
    if (onSend) { onSend(work); return; }
    work().then(onCompleted, failure => setError(failure instanceof Error ? failure.message : 'The rating could not be saved.'));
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
  const canDecide = Boolean(taskId && reviewable);

  const card = <>
    {chrome.header}
    <div data-swipe-ignore className={notificationMessageClass}>
      {replyPending ? <p role="status" className="text-[var(--aglit-color-secondary)]">Loading summary…</p>
        : replyFailed ? <p role="alert" className="text-[var(--aglit-color-danger)]">The summary could not be loaded.</p>
          : replyText ? <MarkdownRenderer content={replyText} />
            : <p className="text-[var(--aglit-color-secondary)]">The employee did not write a summary.</p>}
    </div>
    {todos.isError && !todoItems && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">To-dos could not be loaded.</p>}
    {canDecide && verified && <ReviewRating onRate={rate} />}
    {canDecide && !verified && <div className="space-y-2">
      <ReviewVerify busy={busy} onComplete={complete} />
      <div data-swipe-ignore className={notificationComposerClass}><ChatInputPanel {...notificationComposerProps} todo={todo} sessionId={sessionId}
      attachmentStorageKey={attachmentKey} followUpMessage={reason} onMessageChange={setReason}
      onSendClick={() => void sendChanges()}
      followUpDisabled={busy} isLoadingOverride={busy}
      placeholder="What should change?" /></div>
    </div>}
    {notice && <p role="status" className="text-xs font-medium text-[var(--aglit-color-secondary)]">{notice}</p>}
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
  </>;

  return <ChatScreenStage scope={scope} top={chrome.top} notice={chrome.notice} card={card} cardOnly />;
}
