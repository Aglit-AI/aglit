import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { NotificationActions } from './notifications/NotificationActions';
import { glassButtonClass, glassPrimaryClass } from './glass/LiquidGlass';
import { OverlayLayerContext } from './overlayLayer';
import { useEscapeToClose } from '../hooks/useEscapeToClose';
import { useNotificationTodo } from './notifications/ChatTodoButton';
import { RuntimeAPI } from '../api/runtime-api';
import { useCancelTaskChat, useUpdateTask } from '../hooks/useTasks';
import { humanReviewCompletion, taskCancellationReasons, type TaskCancellationResolution } from './tasks/taskStatus';
import { playHaptic } from '../utils/haptics';
import { TaskReassignForm } from './tasks/TaskReassignForm';
import { sendTaskContinue, TaskContinueButton } from './tasks/TaskContinueButton';
import { ActionResultLine, failedOutcome, receiverFailure, type ActionOutcome } from './notifications/ActionResultLine';
import type { OpenTodoChat } from './approvalOversightModel';
import { ChatScreenStage, clearCardDraft, notificationComposerClass, notificationComposerProps, notificationMessageClass, readComposerAttachments, type StageChrome, useCardDraft } from './notifications/ChatScreenStage';
import { ChatInputPanel } from './chat/shared/ChatInputPanel';
import { MarkdownRenderer } from './MarkdownRenderer';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { useAttachmentStorageKey } from '../stores/attachmentStore';
import type { SendMessageAttachmentInput } from '../api/runtime-api';


/** Progress and failure wording for the result line: "Cancelling EFTO-1…", "Cancel failed: …". */
const ACTION_WORDS = { send: ['Sending to', 'Send failed'], cancel: ['Cancelling', 'Cancel failed'], reassign: ['Reassigning', 'Reassign failed'], complete: ['Completing', 'Completion failed'] } as const;
const taskActionClass = `${glassButtonClass} min-h-11 min-w-0 whitespace-nowrap !px-2 !text-[11px] sm:!text-xs`;

function CancelTaskReasons({ disabled, onSelect }: { disabled: boolean; onSelect: (reason: TaskCancellationResolution) => void }) {
  const [open, setOpen] = useState(false);
  const show = open && !disabled;
  const anchor = useRef<HTMLButtonElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const id = useId();
  const zIndex = useContext(OverlayLayerContext) + 1;
  useEscapeToClose(show, () => {
    setOpen(false);
    anchor.current?.focus({ preventScroll: true });
  }, zIndex);

  useLayoutEffect(() => {
    const trigger = anchor.current;
    const panel = layer.current;
    if (!show || !trigger || !panel) return;
    const viewport = window.visualViewport;
    const position = () => {
      const bounds = trigger.getBoundingClientRect();
      const edge = 8;
      const gap = 6;
      const leftEdge = (viewport?.offsetLeft ?? 0) + edge;
      const topEdge = (viewport?.offsetTop ?? 0) + edge;
      const rightEdge = leftEdge + (viewport?.width ?? window.innerWidth) - edge * 2;
      const bottomEdge = topEdge + (viewport?.height ?? window.innerHeight) - edge * 2;
      if (!bounds.width || bounds.bottom <= topEdge || bounds.top >= bottomEdge) {
        setOpen(false);
        return;
      }
      panel.style.maxWidth = `${rightEdge - leftEdge}px`;
      const { width, height } = panel.getBoundingClientRect();
      const above = bounds.top - height - gap;
      const below = bounds.bottom + gap;
      const top = above >= topEdge || below + height > bottomEdge ? above : below;
      panel.style.left = `${Math.max(leftEdge, Math.min(bounds.right - width, rightEdge - width))}px`;
      panel.style.top = `${Math.max(topEdge, Math.min(top, bottomEdge - height))}px`;
      panel.style.visibility = 'visible';
    };
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !trigger.contains(event.target) && !panel.contains(event.target)) setOpen(false);
    };
    position();
    panel.querySelector('button')?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', dismissOutside, true);
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
    };
  }, [show]);

  return <>
    <button ref={anchor} type="button" aria-label="Cancel reasons" aria-expanded={show} aria-controls={show ? id : undefined}
      disabled={disabled} onClick={() => setOpen(value => !value)} className={`${taskActionClass} grid w-10 shrink-0 place-items-center rounded-l-none border-l-0`}>
      <ChevronDown size={14} aria-hidden="true" />
    </button>
    {show && createPortal(<div ref={layer} id={id} role="group" aria-label="Cancel reasons" data-swipe-ignore
      style={{ zIndex, visibility: 'hidden' }}
      className="fixed flex w-40 flex-col gap-1 rounded-xl border border-[var(--aglit-color-border)] bg-[rgb(var(--aglit-color-surface-rgb))] p-1.5 text-[var(--aglit-color-text)] shadow-xl">
      {taskCancellationReasons.map(({ resolution, label }) => (
        <button key={resolution} type="button" className="min-h-10 rounded-lg px-3 text-left text-sm font-medium hover:bg-current/10 focus-visible:outline focus-visible:outline-2"
          onClick={() => { setOpen(false); onSelect(resolution); }}>{label}</button>
      ))}
    </div>, document.body)}
  </>;
}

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
  const cancelTaskChat = useCancelTaskChat(deviceId ? { deviceId, employeeId } : undefined);
  const scope = { deviceId, employeeId, sessionId };
  const ticket = row.ticketId?.trim().toUpperCase() || undefined;
  const label = ticket ?? 'the task';
  const attachmentKey = useAttachmentStorageKey(`notification-${sessionId}`, deviceId);
  const checklist = todo?.queuedMessages?.filter(item => !item.type || item.type === 'todo');
  const completed = checklist?.filter(item => item.status === 'completed') ?? [];
  const unfinished = row.openTodos ? normalizeTodos(row.openTodos) :
    checklist?.filter(item => item.status === 'pending' || item.status === 'in_progress') ?? [];
  const latestReply = row.lastReply?.trim();
  const statusText = latestReply && /^Done:\s.+\bLeft:\s.+/is.test(latestReply) ? latestReply : undefined;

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
    try {
      await cancelTaskChat.mutateAsync({ taskId, ...scope, resolution, authenticate: false });
    } catch (error) {
      throw receiverFailure(error instanceof Error ? error.message : undefined, 'the cancel') ?? error;
    }
  };
  const cancelTask = (resolution: TaskCancellationResolution = 'cancelled') => {
    if (!taskId || transferPending || confirmed || inFlight.current) return;
    void runAction('cancel', async () => { await cancel(resolution); confirmThenLeave({ action: 'cancel', result: 'ok', message: `Cancelled ${label}. Its remaining to-dos were cancelled.` }); });
  };

  const locked = Boolean(busy || transferPending || confirmed);
  const card = <>
    {chrome.header}
    <div data-swipe-ignore className={notificationMessageClass}>
      {statusText ? <MarkdownRenderer content={statusText} /> : <>
        {latestReply && <MarkdownRenderer content={latestReply} />}
        {checklist && <p><strong>Done:</strong> {completed.length === 0 ? 'No to-dos marked complete.' :
          completed.slice(0, 2).map(item => item.completionSummary || item.content).join('; ')}</p>}
        <p><strong>Left:</strong> {row.openTodoCount} unfinished {row.openTodoCount === 1 ? 'to-do' : 'to-dos'}.
          {unfinished.length > 0 && ` ${unfinished.slice(0, 2).map(item => item.content).join('; ')}`}</p>
        {!latestReply && unfinished.length === 0 && <p className="text-xs text-[var(--aglit-color-secondary)]">The notification only included the to-do count. Open the task chat for more context.</p>}
      </>}
      {latestReply && row.lastReplyTruncated && <p className="text-xs text-[var(--aglit-color-secondary)]">Open the task chat to read the rest of the reply.</p>}
    </div>
    <NotificationActions>
    <div data-swipe-ignore className={notificationComposerClass}><ChatInputPanel {...notificationComposerProps} todo={todo} sessionId={sessionId}
      attachmentStorageKey={attachmentKey} followUpMessage={draft} onMessageChange={setDraft}
      onSendClick={() => void send()}
      followUpDisabled={locked} isLoadingOverride={busy === 'send'} placeholder="Tell it what to do…" /></div>
    {taskId ? <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-end gap-1 sm:gap-2">
        <TaskContinueButton disabled={locked} className={taskActionClass} onClick={sendContinue} />
        <div className="flex min-w-0">
          <button type="button" disabled={locked} onClick={() => cancelTask()} className={`${taskActionClass} flex-1 rounded-r-none`}>
            {busy === 'cancel' ? 'Cancelling…' : 'Cancel Task'}
          </button>
          <CancelTaskReasons disabled={locked} onSelect={cancelTask} />
        </div>
        <button type="button" aria-expanded={expanded} aria-controls={reassignPanel} disabled={Boolean(busy) || confirmed}
          onClick={() => setExpanded(value => !value)} className={taskActionClass}>
          Reassign
        </button>
        <button type="button" disabled={locked} className={`${taskActionClass} ${glassPrimaryClass} gap-1.5`}
          onClick={() => void runAction('complete', async () => {
            await updateTask.mutateAsync({ taskId, employeeId, deviceId: deviceId || undefined, updates: humanReviewCompletion });
            clearCardDraft(draftKey);
            confirmThenLeave({ action: 'complete', result: 'ok', message: `Marked ${label} complete.` });
          })}><Check size={15} className="shrink-0" aria-hidden="true" />{busy === 'complete' ? 'Completing…' : 'Complete Task'}</button>
      </div>
      {taskId && expanded && <div id={reassignPanel} data-swipe-ignore className="max-h-[24dvh] overflow-y-auto overscroll-contain rounded-xl border border-[var(--aglit-color-border)] p-3">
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
