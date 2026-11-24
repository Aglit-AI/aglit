import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Check, FileText, Mic, Play, ThumbsDown } from 'lucide-react';
import { RuntimeAPI, runtimeAPI } from '../api/runtime-api';
import { p1_todoTools } from '../generated/tool-client';
import { useTaskQueryIdentity } from '../hooks/useTaskQueryIdentity';
import { useUpdateTask } from '../hooks/useTasks';
import { playHaptic } from '../utils/haptics';
import MarkdownRenderer from './MarkdownRenderer';
import { executeTool } from '../hooks/useToolsAPI';
import { resolveSessionAssetSrc, SecureImage } from './shared/SecureMedia';
import { appendSessionAssetDeviceScope } from './shared/secureMediaRouting';
import { glassButtonClass, glassFieldClass, glassPrimaryClass, glassSecondaryClass, glassSuccessClass } from './glass/LiquidGlass';
import { ChatScreenStage, type StageChrome } from './notifications/ChatScreenStage';
import type { ReviewChat } from './approvalOversightModel';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { TodoChecklistButton } from './chat/shared/TodoChecklistButton';
import { resolveCompletedTodoProofItemFromTodo } from './chat/text/completedTodoProofItems';
import { resolveMessageContentText } from './chat/text/TextMessageItem';
import { TodoProofMedia, proofMediaKind } from './tasks/TodoProofMedia';
import type { CompletedTodoProofItem } from './chat/text/completedTodoProofItems';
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
  const [todosOpen, setTodosOpen] = useState(false);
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
  const shown = proofs.find(entry => entry.item.id === openProof);
  const unfinished = checklist.length - done.length;
  const scope = { deviceId, employeeId, sessionId };
  const canDecide = Boolean(taskId && reviewable);

  const card = <>
    {chrome.header}
    <div className={`relative overflow-hidden text-sm leading-snug text-[var(--aglit-color-text)] ${summaryOpen ? '' : 'max-h-24 [mask-image:linear-gradient(to_bottom,black_65%,transparent)]'}`}>
      {replyPending ? <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">Loading summary…</p>
        : replyFailed ? <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">The summary could not be loaded.</p>
          : replyText ? <MarkdownRenderer content={replyText} />
            : <p className="text-sm text-[var(--aglit-color-secondary)]">The employee did not write a summary.</p>}
    </div>
    {replyText && replyText.length > 90 && <button type="button" onClick={() => setSummaryOpen(value => !value)}
      className="text-xs font-medium text-[var(--aglit-color-secondary)] underline-offset-4 hover:underline">{summaryOpen ? 'Less' : 'Read all'}</button>}

    <div className="flex items-center gap-2">
      <TodoChecklistButton todos={todoItems} sessionId={sessionId} dialogOpen={todosOpen}
        sizeClass="h-7 w-7 min-h-7 min-w-7 shrink-0 overflow-visible" iconSize={13}
        onClick={() => { setTodosOpen(true); void todos.refetch(); }} />
      <p className="text-xs text-[var(--aglit-color-secondary)]">
        {todosPending ? 'Loading to-dos…' : !todoItems && todos.isError ? 'To-dos could not be loaded.'
          : checklist.length ? <>{done.length} of {checklist.length} done · {withProof} with proof
            {unfinished > 0 && <span className="text-amber-500"> · {unfinished} not done</span>}</> : 'No to-dos'}
      </p>
    </div>
    {proofs.length > 0 && <div data-swipe-ignore className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:thin]" aria-label="Proof for each finished to-do">
      {proofs.map(({ item, proof }) => <ProofTile key={item.id} label={item.content} proof={proof} scope={scope}
        selected={openProof === item.id} flagged={flagged.has(item.id)}
        onSelect={() => setOpenProof(value => value === item.id ? null : item.id)} />)}
    </div>}
    {shown && <div className="aglit-glass-inset space-y-2 rounded-xl p-2">
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 break-words text-sm font-medium text-[var(--aglit-color-text)]">{shown.item.content}</p>
        <button type="button" aria-pressed={flagged.has(shown.item.id)} onClick={() => toggleFlag(shown.item.id)} disabled={busy}
          className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-medium ${flagged.has(shown.item.id)
            ? 'border-red-500/60 bg-red-500/15 text-[var(--aglit-color-danger)]' : 'border-[var(--aglit-line-soft)] text-[var(--aglit-color-secondary)] hover:text-[var(--aglit-color-danger)]'}`}>
          <ThumbsDown size={11} aria-hidden="true" /> {flagged.has(shown.item.id) ? 'Not right' : 'Wrong?'}
        </button>
      </div>
      {shown.item.completionSummary && <p className="whitespace-pre-wrap break-words text-xs text-[var(--aglit-color-secondary)]">{shown.item.completionSummary}</p>}
      {shown.proof && proofMediaKind(shown.proof) ? <TodoProofMedia item={shown.proof} scope={scope} />
        : <p className="inline-flex items-center gap-1 text-[11px] text-amber-500"><AlertTriangle size={11} aria-hidden="true" /> No proof attached</p>}
    </div>}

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
    </form> : <div className="flex items-center justify-end gap-2">
      <button type="button" className={`${glassButtonClass} ${glassSecondaryClass}`} disabled={busy} onClick={startRejection}>
        Request changes
      </button>
      <button type="button" disabled={busy} onClick={() => void approve()} className={`${glassButtonClass} ${glassSuccessClass}`}>
        {!onSend && sending ? 'Checking…' : !onSend && reviewMutation.isPending ? 'Completing…' : 'Looks good'}
      </button>
    </div>)}
    {notice && <p role="status" className="text-xs font-medium text-[var(--aglit-color-secondary)]">{notice}</p>}
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
    {todosOpen && <Suspense fallback={null}>
      <TodoListDialog isOpen onClose={() => setTodosOpen(false)} todos={todoItems} sessionId={sessionId} />
    </Suspense>}
  </>;

  return <ChatScreenStage scope={scope} top={chrome.top} notice={chrome.notice} onOpenScreen={chrome.onOpenScreen}
    card={card} />;
}

/** A finished to-do's proof as a small tile; tapping it opens the full proof below. */
function ProofTile({ label, proof, scope, selected, flagged, onSelect }: {
  label: string; proof: CompletedTodoProofItem | null | undefined; selected: boolean; flagged: boolean; onSelect: () => void;
  /** The chat's computer, so the thumbnail loads from where the proof was saved. */
  scope: { deviceId: string; employeeId: string; sessionId: string };
}) {
  const kind = proof ? proofMediaKind(proof) : null;
  const imageSrc = proof?.proofImagePath
    ? resolveSessionAssetSrc([appendSessionAssetDeviceScope(proof.proofImagePath, scope)], { hostFileContext: scope }) ?? proof.proofImagePath
    : undefined;
  const Icon = kind === 'video' ? Play : kind === 'audio' ? Mic : kind === 'file' ? FileText : null;
  return <button type="button" onClick={onSelect} aria-pressed={selected} title={label}
    className={`relative w-24 shrink-0 text-left focus-visible:outline-none ${selected ? '' : 'opacity-95'}`}>
    <span className={`relative flex h-16 items-center justify-center overflow-hidden rounded-lg border-2 ${flagged ? 'border-red-400'
      : selected ? 'border-[var(--aglit-color-text)]' : 'border-transparent'} ${kind ? 'bg-[var(--aglit-color-raised)]' : 'bg-amber-500/10'}`}>
      {imageSrc && <SecureImage src={imageSrc} alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy"
        errorFallback={<span aria-hidden="true" />} />}
      {Icon && <span className="relative inline-flex size-6 items-center justify-center rounded-full bg-black/55 text-white"><Icon size={12} aria-hidden="true" /></span>}
      {!kind && <AlertTriangle size={14} className="text-amber-500" aria-label="No proof" />}
      <span className={`absolute right-1 top-1 inline-flex size-4 items-center justify-center rounded-full ${flagged ? 'bg-red-600' : 'bg-emerald-600'} text-white`}>
        {flagged ? <ThumbsDown size={9} aria-hidden="true" /> : <Check size={10} aria-hidden="true" />}
      </span>
    </span>
    <span className="mt-1 block truncate text-[10px] text-[var(--aglit-color-secondary)]">{label}</span>
  </button>;
}
