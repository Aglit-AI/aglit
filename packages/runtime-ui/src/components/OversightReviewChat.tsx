import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ThumbsDown } from 'lucide-react';
import { RuntimeAPI, runtimeAPI } from '../api/runtime-api';
import { p1_todoTools } from '../generated/tool-client';
import { useTaskQueryIdentity } from '../hooks/useTaskQueryIdentity';
import { useUpdateTask } from '../hooks/useTasks';
import { playHaptic } from '../utils/haptics';
import MarkdownRenderer from './MarkdownRenderer';
import { executeTool } from '../hooks/useToolsAPI';
import { glassButtonClass, glassFieldClass, glassPrimaryClass, glassSecondaryClass, glassSuccessClass } from './glass/LiquidGlass';
import { ChatScreenStage, type StageChrome } from './notifications/ChatScreenStage';
import type { ReviewChat } from './approvalOversightModel';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { resolveCompletedTodoProofItemFromTodo } from './chat/text/completedTodoProofItems';
import { resolveMessageContentText } from './chat/text/TextMessageItem';
import { TodoProofMedia, proofMediaKind } from './tasks/TodoProofMedia';
import type { CompletedTodoProofItem } from './chat/text/completedTodoProofItems';
import { hasReviewableTodos, humanReviewCompletion } from './tasks/taskStatus';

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
 * with the proof it was marked done with. Looks good completes the task;
 * Request changes sends the reason (and any flagged to-dos) back to the chat.
 * Both first check the task again, so two reviewers do not both act on it.
 */
export function OversightReviewChat({ row, chrome = {}, onCompleted, onUnavailable, onSend }: {
  row: ReviewChat;
  chrome?: StageChrome;
  onCompleted: () => void;
  onUnavailable?: () => void;
  /** Sends behind the next card instead of waiting here. */
  onSend?: (task: () => Promise<void>) => void;
}) {
  const { deviceId, employeeId, sessionId, taskId } = row;
  const identity = useTaskQueryIdentity(deviceId);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [flagged, setFlagged] = useState<Set<string>>(() => new Set());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [openProof, setOpenProof] = useState<string | null>(null);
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
  const replyText = lastMessage.data ?? projectedReply ?? (lastMessage.isError ? undefined : row.lastReply);
  const replyPending = replyText === undefined && lastMessage.isPending;
  const replyFailed = replyText === undefined && lastMessage.isError;
  const checklist = (todoItems ?? []).filter(item => !item.type || item.type === 'todo');
  const done = checklist.filter(item => item.status === 'completed');
  const reviewable = hasReviewableTodos(checklist);
  const todosKnown = Boolean(todoItems);
  useEffect(() => {
    if (todosKnown && !reviewable) onUnavailable?.();
  }, [todosKnown, reviewable, onUnavailable]);
  useEffect(() => { if (rejecting) reasonInput.current?.focus(); }, [rejecting]);

  const busy = sending || reviewMutation.isPending;
  /** False when a teammate already completed or cancelled this task. */
  const reviewOpen = async () => {
    if (!taskId) return false;
    const result = await executeTool({ toolName: 'p1_task', args: { action: 'get', taskId }, deviceId, employeeId, sessionId,
      persistExecution: false, x_aglit_ai_tool_reason: 'Check the task is still waiting for review', x_aglit_ai_risk_score: 5 })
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
  const approve = async () => {
    if (!taskId || busy) return;
    if (onSend) {
      playHaptic('success');
      onSend(async () => {
        if (!(await reviewOpen())) return;
        await reviewMutation.mutateAsync({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion });
      });
      return;
    }
    setError('');
    setSending(true);
    const open = await stillInReview();
    setSending(false);
    if (!open) return;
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
    if (onSend) {
      playHaptic('warning');
      onSend(async () => {
        if (!(await reviewOpen())) return;
        const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
        const result = await client.sendMessage(message, employeeId, sessionId, { deviceId, clientMessageId: submission.id });
        if (!result.success || result.sessionId !== sessionId) throw new Error('The change request could not be confirmed.');
      });
      return;
    }
    setSending(true);
    setError('');
    try {
      if (!(await stillInReview())) return;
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

  const proofs = done.map(item => ({ item, proof: resolveCompletedTodoProofItemFromTodo(item) }));
  // The first proof shows until another is picked.
  const shown = proofs.find(entry => entry.item.id === openProof)
    ?? proofs.find(entry => entry.proof && proofMediaKind(entry.proof)) ?? proofs[0];
  const scope = { deviceId, employeeId, sessionId };
  const canDecide = Boolean(taskId && reviewable);

  const card = <>
    {chrome.header}
    <div role="button" tabIndex={0} aria-expanded={summaryOpen} onClick={() => setSummaryOpen(value => !value)}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSummaryOpen(value => !value); } }}
      className={`cursor-pointer text-sm leading-snug text-[var(--aglit-color-text)] ${summaryOpen ? '' : 'line-clamp-2'}`}>
      {replyPending ? <p role="status" className="text-[var(--aglit-color-secondary)]">Loading summary…</p>
        : replyFailed ? <p role="alert" className="text-[var(--aglit-color-danger)]">The summary could not be loaded.</p>
          : replyText ? <MarkdownRenderer content={replyText} />
            : <p className="text-[var(--aglit-color-secondary)]">The employee did not write a summary.</p>}
    </div>
    {todos.isError && !todoItems && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">To-dos could not be loaded.</p>}

    {canDecide && (rejecting ? <form className="space-y-2" onSubmit={event => { event.preventDefault(); void sendChanges(); }}>
      <textarea ref={reasonInput} rows={2} maxLength={4000} required value={reason} disabled={sending} aria-label="What is wrong?"
        onChange={event => setReason(event.target.value)}
        placeholder={flagged.size ? `What is wrong with the ${flagged.size} flagged ${flagged.size === 1 ? 'to-do' : 'to-dos'}?` : 'What is wrong? Tell it what to fix…'}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          if (!event.repeat && reason.trim()) event.currentTarget.form?.requestSubmit();
        }}
        className={`${glassFieldClass} resize-none`} />
      <div className="flex items-center justify-end gap-2">
        <button type="button" className={`${glassButtonClass} ${glassSecondaryClass}`} disabled={sending}
          onClick={() => { setRejecting(false); setReason(''); setFlagged(new Set()); }}>Cancel</button>
        <button type="submit" className={`${glassButtonClass} ${glassPrimaryClass}`} disabled={sending || !reason.trim()}>
          {sending ? 'Sending…' : 'Send back'}
        </button>
      </div>
    </form> : <div className="flex items-center gap-2">
      {proofs.length > 1 && <div className="mr-auto flex items-center" aria-label="Proofs">
        {proofs.map(({ item }, position) => <button key={item.id} type="button" onClick={() => setOpenProof(item.id)}
          aria-pressed={shown?.item.id === item.id} aria-label={`Proof ${position + 1}: ${item.content}`} title={item.content}
          className="inline-flex size-6 items-center justify-center">
          <span className={`size-2 rounded-full ${flagged.has(item.id) ? 'bg-red-500'
            : shown?.item.id === item.id ? 'bg-[var(--aglit-color-text)]' : 'bg-[var(--aglit-color-secondary)] opacity-40'}`} />
        </button>)}
      </div>}
      <button type="button" className={`${proofs.length > 1 ? '' : 'ml-auto'} ${glassButtonClass} ${glassSecondaryClass}`} disabled={busy} onClick={startRejection}>
        Request changes
      </button>
      <button type="button" disabled={busy} onClick={() => void approve()} className={`${glassButtonClass} ${glassSuccessClass}`}>
        {!onSend && sending ? 'Checking…' : !onSend && reviewMutation.isPending ? 'Completing…' : 'Looks good'}
      </button>
    </div>)}
    {notice && <p role="status" className="text-xs font-medium text-[var(--aglit-color-secondary)]">{notice}</p>}
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
  </>;

  return <ChatScreenStage scope={scope} top={chrome.top} notice={chrome.notice} onOpenScreen={chrome.onOpenScreen}
    card={card} background={shown ? insets => <ProofBackground entry={shown} scope={scope} bottom={insets.bottom}
      flagged={flagged.has(shown.item.id)} disabled={busy} onFlag={() => toggleFlag(shown.item.id)} /> : undefined} />;
}

/** The selected to-do's proof, full size behind the card, with its title and a flag for a wrong result. */
function ProofBackground({ entry, scope, bottom, flagged, disabled, onFlag }: {
  entry: { item: { id: string; content: string; completionSummary?: string }; proof: CompletedTodoProofItem | null | undefined };
  scope: { deviceId: string; employeeId: string; sessionId: string };
  bottom: number; flagged: boolean; disabled: boolean; onFlag: () => void;
}) {
  const hasProof = Boolean(entry.proof && proofMediaKind(entry.proof));
  return <div className="flex h-full flex-col gap-2 px-3 pt-3" style={{ paddingBottom: bottom }}>
    <div className="flex items-start gap-2">
      <p className="min-w-0 flex-1 line-clamp-2 text-sm font-medium text-[var(--aglit-color-text)]" title={entry.item.completionSummary || entry.item.content}>
        <span className="font-normal text-[var(--aglit-color-secondary)]">Proof · </span>{entry.item.content}
      </p>
      <button type="button" aria-pressed={flagged} onClick={onFlag} disabled={disabled}
        className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium ${flagged
          ? 'border-red-500/60 bg-red-500/15 text-[var(--aglit-color-danger)]' : 'border-[var(--aglit-line-soft)] text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-danger)]'}`}>
        <ThumbsDown size={11} aria-hidden="true" /> {flagged ? 'Not right' : 'Wrong?'}
      </button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-xl">
      {hasProof && entry.proof ? <TodoProofMedia item={entry.proof} scope={scope} />
        : <p className="inline-flex items-center gap-1 text-xs text-amber-500"><AlertTriangle size={12} aria-hidden="true" /> No proof attached</p>}
    </div>
  </div>;
}
