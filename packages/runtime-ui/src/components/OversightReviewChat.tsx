import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleSlash, ThumbsDown } from 'lucide-react';
import { RuntimeAPI, runtimeAPI } from '../api/runtime-api';
import { p1_todoTools } from '../generated/tool-client';
import { useTaskQueryIdentity } from '../hooks/useTaskQueryIdentity';
import { useUpdateTask } from '../hooks/useTasks';
import { playHaptic } from '../utils/haptics';
import MarkdownRenderer from './MarkdownRenderer';
import { SwipeDecision } from './SwipeDecision';
import { primaryApprovalActionClass, secondaryApprovalActionClass } from './approvalActionStyles';
import type { ReviewChat } from './approvalOversightModel';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { TodoChecklistButton } from './chat/shared/TodoChecklistButton';
import { resolveCompletedTodoProofItemFromTodo } from './chat/text/completedTodoProofItems';
import { resolveMessageContentText } from './chat/text/TextMessageItem';
import { TodoProofMedia, proofMediaKind } from './tasks/TodoProofMedia';
import { hasReviewableTodos, humanReviewCompletion } from './tasks/taskStatus';

const TodoListDialog = lazy(() => import('./chat/shared/TodoListDialog').then(module => ({ default: module.TodoListDialog })));

const changeRequest = (reason: string, flagged: string[]) => [
  'I reviewed your results and they are not right yet.',
  '',
  reason,
  ...(flagged.length ? ['', 'These to-dos need to be redone:', ...flagged.map(item => `- ${item}`)] : []),
  '',
  'Reopen or add to-dos for this, fix it, verify it in the real product, and mark each to-do done with new proof.',
].join('\n');

/**
 * One Ready for Review task as a rubric: the Employee's summary, then each to-do
 * with the proof it was marked done with. Looks Good! completes the task;
 * Request changes sends the reason (and any flagged to-dos) back to the chat.
 */
export function OversightReviewChat({ row, onCompleted, onUnavailable }: {
  row: ReviewChat;
  onCompleted: () => void;
  onUnavailable?: () => void;
}) {
  const { deviceId, employeeId, sessionId, taskId } = row;
  const identity = useTaskQueryIdentity(deviceId);
  const [todosOpen, setTodosOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [flagged, setFlagged] = useState<Set<string>>(() => new Set());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<{ text: string; id: string } | null>(null);
  const reasonInput = useRef<HTMLTextAreaElement>(null);
  const reviewMutation = useUpdateTask(deviceId ? { deviceId } : undefined);

  // The computer sends the summary and to-dos with its inventory; read them only
  // when it did not (older computer, slow read) or the full summary is asked for.
  const projectedReply = row.lastReplyTruncated && summaryOpen ? undefined : row.lastReply;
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
  const todosPending = !todoItems && todos.isPending;
  const replyText = lastMessage.data ?? projectedReply ?? (lastMessage.isError ? undefined : row.lastReply);
  const replyPending = replyText === undefined && lastMessage.isPending;
  const replyFailed = replyText === undefined && lastMessage.isError;
  const checklist = (todoItems ?? []).filter(item => !item.type || item.type === 'todo');
  const done = checklist.filter(item => item.status === 'completed');
  const withProof = done.filter(item => {
    const proof = resolveCompletedTodoProofItemFromTodo(item);
    return proof && proofMediaKind(proof);
  }).length;
  const reviewable = hasReviewableTodos(checklist);
  const todosKnown = Boolean(todoItems);
  useEffect(() => {
    if (todosKnown && !reviewable) onUnavailable?.();
  }, [todosKnown, reviewable, onUnavailable]);
  useEffect(() => { if (rejecting) reasonInput.current?.focus(); }, [rejecting]);

  const busy = sending || reviewMutation.isPending;
  const approve = () => {
    if (!taskId || busy) return;
    setError('');
    reviewMutation.mutate({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion }, {
      onSuccess: () => { playHaptic('success'); onCompleted(); },
      onError: failure => setError(failure.message),
    });
  };
  const startRejection = () => { if (!busy) { setRejecting(true); setError(''); } };
  const sendChanges = async () => {
    const text = reason.trim();
    if (!text || busy) return;
    const message = changeRequest(text, checklist.filter(item => flagged.has(item.id)).map(item => item.content.trim()));
    if (request.current?.text !== message) request.current = { text: message, id: crypto.randomUUID() };
    const submission = request.current;
    setSending(true);
    setError('');
    try {
      const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
      const result = await client.sendMessage(message, employeeId, sessionId, { deviceId, clientMessageId: submission.id });
      if (!result.success || result.sessionId !== sessionId) throw new Error('The change request could not be confirmed.');
      request.current = null;
      playHaptic('warning');
      onCompleted();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The change request could not be sent.');
    } finally {
      setSending(false);
    }
  };
  const toggleFlag = (id: string) => setFlagged(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    if (next.size) setRejecting(true);
    return next;
  });

  return <SwipeDecision disabled={!taskId || !reviewable || busy || rejecting}
    approveLabel="Looks Good" rejectLabel="Request changes" onApprove={approve} onReject={startRejection}>
    <section className="min-w-0 space-y-3 rounded-xl border border-[var(--aglit-color-border)] bg-[var(--aglit-color-raised)] p-3">
      <div>
        <h3 className="text-xs font-medium text-[var(--aglit-color-secondary)]">Summary from the Employee</h3>
        <div className={`mt-1 overflow-hidden rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-3 py-2 text-sm text-[var(--aglit-color-text)] ${summaryOpen ? '' : 'max-h-40'}`}>
          {replyPending ? <p role="status" className="text-[var(--aglit-color-secondary)]">Loading message…</p>
            : replyFailed ? <p role="alert" className="text-[var(--aglit-color-danger)]">The last message could not be loaded.</p>
              : replyText ? <MarkdownRenderer content={replyText} />
                : <p className="text-[var(--aglit-color-secondary)]">The Employee did not write a summary.</p>}
        </div>
        {replyText && replyText.length > 280 && <button type="button" onClick={() => setSummaryOpen(value => !value)}
          className="mt-1 text-xs font-medium text-[var(--aglit-color-text)] underline underline-offset-4">
          {summaryOpen ? 'Show less' : 'Show full summary'}
        </button>}
      </div>

      <div>
        <div className="flex items-center gap-2">
          <TodoChecklistButton todos={todoItems} sessionId={sessionId} dialogOpen={todosOpen}
            sizeClass="h-8 w-8 min-h-8 min-w-8 shrink-0 overflow-visible" iconSize={14}
            onClick={() => { setTodosOpen(true); void todos.refetch(); }} />
          <h3 className="text-xs font-medium text-[var(--aglit-color-secondary)]">
            {todosPending ? 'Loading to-dos…' : !todoItems && todos.isError ? 'To-dos could not be loaded.'
              : checklist.length ? `${done.length} of ${checklist.length} done · ${withProof} with proof` : 'No to-dos'}
          </h3>
        </div>
        {checklist.length > 0 && <ol className="mt-2 space-y-2">
          {checklist.map(item => {
            const proof = resolveCompletedTodoProofItemFromTodo(item);
            const completed = item.status === 'completed';
            const isFlagged = flagged.has(item.id);
            return <li key={item.id} className={`min-w-0 rounded-lg border p-2 ${isFlagged
              ? 'border-red-300 bg-red-50' : 'border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)]'}`}>
              <div className="flex items-start gap-2">
                {completed ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" aria-label="Done" />
                  : <CircleSlash size={15} className="mt-0.5 shrink-0 text-neutral-400" aria-label={item.status} />}
                <div className="min-w-0 flex-1">
                  <p className={`break-words text-sm ${completed ? 'text-[var(--aglit-color-text)]' : 'text-[var(--aglit-color-secondary)] line-through'}`}>{item.content}</p>
                  {item.completionSummary && <p className="mt-0.5 whitespace-pre-wrap break-words text-xs text-[var(--aglit-color-secondary)]">{item.completionSummary}</p>}
                </div>
                {completed && <button type="button" aria-pressed={isFlagged} onClick={() => toggleFlag(item.id)} disabled={busy}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium ${isFlagged
                    ? 'border-red-400 bg-red-100 text-red-800' : 'border-[var(--aglit-color-border)] text-[var(--aglit-color-secondary)] hover:text-red-700'}`}>
                  <ThumbsDown size={11} aria-hidden="true" /> {isFlagged ? 'Not right' : 'Wrong?'}
                </button>}
              </div>
              {completed && proof && proofMediaKind(proof) ? <TodoProofMedia item={proof} className="mt-2" />
                : completed ? <p className="mt-1 inline-flex items-center gap-1 text-[11px] text-amber-700">
                  <AlertTriangle size={11} aria-hidden="true" /> No proof attached
                </p> : null}
            </li>;
          })}
        </ol>}
      </div>

      {taskId && reviewable && (rejecting ? <form className="space-y-2" onSubmit={event => { event.preventDefault(); void sendChanges(); }}>
        <label className="block text-sm font-medium text-[var(--aglit-color-text)]">What is wrong?
          <textarea ref={reasonInput} rows={3} maxLength={4000} required value={reason} disabled={sending}
            onChange={event => setReason(event.target.value)} placeholder="Describe what to fix…"
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              event.preventDefault();
              if (!event.repeat && reason.trim()) event.currentTarget.form?.requestSubmit();
            }}
            className="mt-1 block w-full rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-surface)] px-3 py-2 text-base text-[var(--aglit-color-text)]" />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className={secondaryApprovalActionClass} disabled={sending}
            onClick={() => { setRejecting(false); setReason(''); setFlagged(new Set()); }}>Cancel</button>
          <button type="submit" className={primaryApprovalActionClass} disabled={sending || !reason.trim()}>
            {sending ? 'Sending…' : 'Send back'}
          </button>
        </div>
      </form> : <div className="grid grid-cols-2 gap-2">
        <button type="button" className={`min-h-11 ${secondaryApprovalActionClass}`} disabled={busy} onClick={startRejection}>
          Request changes
        </button>
        <button type="button" disabled={busy} onClick={approve}
          className="min-h-11 rounded-full bg-[var(--aglit-color-success)] px-4 py-2 text-sm font-semibold text-[var(--aglit-color-on-success)] disabled:opacity-60">
          {reviewMutation.isPending ? 'Completing…' : 'Looks Good!'}
        </button>
      </div>)}
      {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
      {todosOpen && <Suspense fallback={null}>
        <TodoListDialog isOpen onClose={() => setTodosOpen(false)} todos={todoItems} sessionId={sessionId} />
      </Suspense>}
    </section>
  </SwipeDecision>;
}
