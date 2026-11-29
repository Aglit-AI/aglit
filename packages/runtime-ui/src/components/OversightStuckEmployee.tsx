import { NotificationActions } from './notifications/NotificationActions';
import { useEffect, useId, useRef, useState } from 'react';
import { useNotificationTodo } from './notifications/ChatTodoButton';
import { RuntimeAPI } from '../api/runtime-api';
import { executeTool } from '../hooks/useToolsAPI';
import { useUpdateTask } from '../hooks/useTasks';
import { humanReviewCompletion, taskCancellationReasons, type TaskCancellationResolution } from './tasks/taskStatus';
import { playHaptic } from '../utils/haptics';
import { TaskReassignForm } from './tasks/TaskReassignForm';
import { sendTaskContinue, TaskContinueButton } from './tasks/TaskContinueButton';
import { ActionResultLine, actionFailure, failedOutcome, receiverFailure, type ActionOutcome } from './notifications/ActionResultLine';
import type { OpenTodoChat } from './approvalOversightModel';
import { ChatScreenStage, clearCardDraft, notificationComposerClass, notificationComposerProps, notificationMessageClass, readComposerAttachments, type StageChrome, useCardDraft } from './notifications/ChatScreenStage';
import { ChatInputPanel } from './chat/shared/ChatInputPanel';
import { MarkdownRenderer } from './MarkdownRenderer';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { useAttachmentStorageKey } from '../stores/attachmentStore';
import type { SendMessageAttachmentInput } from '../api/runtime-api';


/** Progress and failure wording for the result line: "Cancelling EFTO-1…", "Cancel failed: …". */
const ACTION_WORDS = { send: ['Sending to', 'Send failed'], cancel: ['Cancelling', 'Cancel failed'], reassign: ['Reassigning', 'Reassign failed'], complete: ['Completing', 'Completion failed'] } as const;
const taskActionClass = 'min-w-0 whitespace-normal rounded-full border border-[var(--aglit-color-border)] px-2 py-2 text-[11px] font-medium text-[var(--aglit-color-text)] transition hover:enabled:bg-current/10 disabled:cursor-not-allowed disabled:opacity-50';

/** A cancel may cross to the computer a task moved to, so it gets a generous wait. */
const CANCEL_ANSWER_MS = 90_000;

/**
 * An employee that ended its turn with to-dos open. A typed line tells it what to
 * do; the screen opens to take over. Before acting, the
 * chat is checked again so a teammate who already got it going is not doubled.
 */
export function OversightStuckEmployee({ row, chrome = {}, onResolved, onSend }: {
  row: OpenTodoChat;
  chrome?: StageChrome;
  onResolved: () => void;
  /** Sends behind the next card instead of waiting here. */
  onSend?: (task: () => Promise<void>) => void;
}) {
  const todo = useNotificationTodo(row);
  const draftKey = `stuck:${row.sessionId}`;
  const [draft, setDraft] = useCardDraft(draftKey);
  const [busy, setBusy] = useState<keyof typeof ACTION_WORDS | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [cancelReasonsOpen, setCancelReasonsOpen] = useState(false);
  const [transferPending, setTransferPending] = useState(false);
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);
  const request = useRef<{ text: string; id: string } | null>(null);
  const continueRequest = useRef<string | null>(null);
  const inFlight = useRef(false);
  const continueSubmitted = useRef(false);
  const reassignPanel = useId();
  // Cancel and Reassign keep the card until the computer confirms, show the result
  // under the actions, and only then move on.
  const [confirmed, setConfirmed] = useState(false);
  const leaveTimer = useRef<number | undefined>(undefined);
  const leave = useRef<{ moveOn: () => void; resolved: () => void }>({ moveOn: () => undefined, resolved: () => undefined });
  leave.current = {
    // With a queue, the dialog hides this card and shows the next one.
    moveOn: () => { if (onSend) onSend(async () => undefined); else onResolved(); },
    resolved: onResolved,
  };
  useEffect(() => () => {
    if (leaveTimer.current === undefined) return;
    window.clearTimeout(leaveTimer.current);
    leave.current.resolved();
  }, []);
  const confirmThenLeave = (confirmation?: ActionOutcome) => {
    playHaptic('success');
    if (confirmation) setOutcome(confirmation);
    setConfirmed(true);
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = window.setTimeout(() => { leaveTimer.current = undefined; leave.current.moveOn(); }, 1_400);
  };
  const { deviceId, employeeId, sessionId, taskId } = row;
  const updateTask = useUpdateTask(deviceId ? { deviceId } : undefined);
  const scope = { deviceId, employeeId, sessionId };
  const ticket = row.ticketId?.trim().toUpperCase() || undefined;
  const label = ticket ?? 'the task';
  const attachmentKey = useAttachmentStorageKey(`notification-${sessionId}`, deviceId);
  const checklist = todo?.queuedMessages?.filter(item => !item.type || item.type === 'todo');
  const completed = checklist?.filter(item => item.status === 'completed') ?? [];
  const unfinished = row.openTodos ? normalizeTodos(row.openTodos) :
    checklist?.filter(item => item.status === 'pending' || item.status === 'in_progress') ?? [];
  const statusText = !row.lastReplyTruncated && /^Done:\s.+\bLeft:\s.+\bNeeded from you:\s.+/is.test(row.lastReply ?? '')
    ? row.lastReply : undefined;

  const runAction = async (action: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setOutcome({ action, result: 'pending', message: `${ACTION_WORDS[action][0]} ${label}…` });
    try { await work(); }
    catch (failure) { setOutcome(failedOutcome(action, ACTION_WORDS[action][1], failure)); }
    finally { setBusy(null); inFlight.current = false; }
  };

  /** Sends a message to the chat behind the next card. */
  const sendBehind = (text: string, attachments?: SendMessageAttachmentInput[]) => {
    if (!onSend || transferPending) return false;
    const id = crypto.randomUUID();
    playHaptic('success');
    onSend(async () => {
      const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
      const result = await client.sendMessage(text, employeeId, sessionId, { deviceId, clientMessageId: id, attachments });
      if (!result.success || result.sessionId !== sessionId) throw new Error('The message could not be confirmed.');
      clearCardDraft(draftKey);
    });
    return true;
  };

  // A typed instruction is the person's own words, so it is sent even when a
  // teammate also nudged the employee.
  const send = async () => {
    const text = draft.trim();
    if (inFlight.current || transferPending || confirmed || continueSubmitted.current) return;
    const files = await readComposerAttachments(attachmentKey);
    if (inFlight.current || continueSubmitted.current) return;
    if (!text && !files.attachments.length) return;
    if (sendBehind(text, files.attachments)) { files.clear(); return; }
    await sendNow(text, files);
  };
  const sendContinue = () => {
    if (inFlight.current || transferPending || confirmed || continueSubmitted.current) return;
    void runAction('send', async () => {
      const clientMessageId = continueRequest.current ??= crypto.randomUUID();
      const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
      await sendTaskContinue(client, scope, clientMessageId);
      continueSubmitted.current = true;
      confirmThenLeave({ action: 'send', result: 'ok', message: `Sent Continue to ${label}.` });
    });
  };
  const sendNow = (text: string, files: Awaited<ReturnType<typeof readComposerAttachments>>) => runAction('send', async () => {
    if (request.current?.text !== text) request.current = { text, id: crypto.randomUUID() };
    const submission = request.current;
    const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
    const result = await client.sendMessage(text, employeeId, sessionId, {
      deviceId, clientMessageId: submission.id, attachments: files.attachments,
    });
    if (!result.success || result.sessionId !== sessionId) throw new Error('The message could not be confirmed.');
    files.clear();
    setDraft('');
    request.current = null;
    playHaptic('success');
    setOutcome({ action: 'send', result: 'ok', message: `Sent to ${label}. The employee is continuing.` });
    onResolved();
  });

  // The click is the decision: no extra confirmation. The card stays until the computer
  // confirms, so a refused cancel is seen here instead of on another card.
  // Cancelling is the person's decision about the task, so it is never skipped because the
  // chat showed activity since the card appeared. (That check dismissed the card without
  // cancelling, and the task came back: EFTO-393, 2026-11-25.)
  const cancel = async (resolution: TaskCancellationResolution) => {
    if (!taskId) return;
    // A computer that never answers must not leave the button on "Cancelling…" for good.
    const abort = new AbortController();
    let timer: number | undefined;
    const noAnswer = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => {
        abort.abort();
        reject(actionFailure('The computer did not answer in time, so the task may not be cancelled. Try again.', 'no_answer'));
      }, CANCEL_ANSWER_MS);
    });
    try {
      const result = await Promise.race([executeTool({ toolName: 'p1_task', args: {
        action: 'cancel', taskId, complete_session_id: sessionId, resolution,
      }, ...scope, signal: abort.signal, x_aglit_ai_tool_reason: 'Cancel the task the person chose to cancel' }), noAnswer]);
      if (!result.success || result.data?.taskId !== taskId)
        throw receiverFailure(result.error, 'the cancel') ??
          actionFailure(result.error || 'Task cancellation could not be confirmed.', result.code ?? (result.success ? 'unconfirmed' : undefined));
      if (result.data?.cancelled !== true || result.data?.closedOnThisComputerOnly === true)
        throw actionFailure(result.data?.advisory || 'Task cancellation could not be confirmed.', 'unconfirmed');
    } finally {
      window.clearTimeout(timer);
    }
  };
  const cancelTask = (resolution: TaskCancellationResolution = 'cancelled') => {
    if (!taskId || transferPending || confirmed || inFlight.current) return;
    setCancelReasonsOpen(false);
    void runAction('cancel', async () => { await cancel(resolution); confirmThenLeave({ action: 'cancel', result: 'ok', message: `Cancelled ${label}. Its remaining to-dos were cancelled.` }); });
  };

  const locked = Boolean(busy || transferPending || confirmed);
  const card = <>
    {chrome.header}
    <div data-swipe-ignore className={notificationMessageClass}>
      {statusText ? <MarkdownRenderer content={statusText} /> : <>
        {checklist && <p><strong>Done:</strong> {completed.length === 0 ? 'No to-dos marked complete.' :
          completed.slice(0, 2).map(item => item.completionSummary || item.content).join('; ')}</p>}
        <p><strong>Left:</strong> {row.openTodoCount} unfinished {row.openTodoCount === 1 ? 'to-do' : 'to-dos'}.
          {unfinished.length > 0 && ` ${unfinished.slice(0, 2).map(item => item.content).join('; ')}`}</p>
      </>}
    </div>
    <NotificationActions>
    <div data-swipe-ignore className={notificationComposerClass}><ChatInputPanel {...notificationComposerProps} todo={todo} sessionId={sessionId}
      attachmentStorageKey={attachmentKey} followUpMessage={draft} onMessageChange={setDraft}
      onSendClick={() => void send()}
      followUpDisabled={locked} isLoadingOverride={busy === 'send'} placeholder="Tell it what to do…" /></div>
    {taskId ? <div className="space-y-2">
      {taskId && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <TaskContinueButton disabled={locked} className={taskActionClass} onClick={sendContinue} />
        <div className="group relative flex min-w-0">
          <button type="button" disabled={locked} onClick={() => cancelTask()} className={`${taskActionClass} flex-1`}>
            {busy === 'cancel' ? 'Cancelling…' : 'Cancel Task'}
          </button>
          <button type="button" aria-label="Cancel reasons" aria-expanded={cancelReasonsOpen} disabled={locked}
            onClick={() => setCancelReasonsOpen(value => !value)} className={taskActionClass}>▾</button>
          {!locked && <div className={`absolute bottom-full left-0 z-10 min-w-max rounded-lg border border-[var(--aglit-color-border)] bg-[var(--aglit-color-bg)] p-1 shadow-lg ${cancelReasonsOpen ? 'flex' : 'hidden group-hover:flex group-focus-within:flex'}`}>
            {taskCancellationReasons.map(({ resolution, label: reasonLabel }) => (
              <button key={resolution} type="button" className={taskActionClass} onClick={() => cancelTask(resolution)}>{reasonLabel}</button>
            ))}
          </div>}
        </div>
        <button type="button" aria-expanded={expanded} aria-controls={reassignPanel} disabled={Boolean(busy) || confirmed}
          onClick={() => setExpanded(value => !value)} className={taskActionClass}>
          Reassign
        </button>
        <button type="button" disabled={locked} className={taskActionClass}
          onClick={() => void runAction('complete', async () => {
            await updateTask.mutateAsync({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion });
            clearCardDraft(draftKey);
            confirmThenLeave({ action: 'complete', result: 'ok', message: `Marked ${label} complete.` });
          })}>{busy === 'complete' ? 'Completing…' : 'Complete Task'}</button>
      </div>}
      {taskId && expanded && <div id={reassignPanel}>
        <TaskReassignForm scope={scope} taskId={taskId} disabled={Boolean(busy && busy !== 'reassign') || confirmed}
          onBusyChange={value => { inFlight.current = value; setBusy(value ? 'reassign' : null); }}
          onPendingChange={setTransferPending} onCompleted={() => confirmThenLeave()}
          ticket={ticket} onOutcome={setOutcome} />
      </div>}
      <ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} />
    </div> : <ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} />}
    </NotificationActions>
  </>;

  return <ChatScreenStage scope={scope} top={chrome.top} onOpenScreen={chrome.onOpenScreen}
    card={card} />;
}
