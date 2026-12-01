import { TaskReassignForm } from './tasks/TaskReassignForm';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { NotificationActions } from './notifications/NotificationActions';
import { glassButtonClass, glassPrimaryClass } from './glass/LiquidGlass';
import { useNotificationTodo } from './notifications/ChatTodoButton';
import { RuntimeAPI } from '../api/runtime-api';
import { playHaptic } from '../utils/haptics';
import { useTaskMoreActions } from './notifications/TaskMoreActions';
import { sendTaskContinue, TaskContinueButton } from './tasks/TaskContinueButton';
import { ActionResultLine, failedOutcome, type ActionOutcome } from './notifications/ActionResultLine';
import type { OpenTodoChat } from './approvalOversightModel';
import { ChatScreenStage, clearCardDraft, notificationComposerClass, notificationComposerProps, notificationMessageClass, readComposerAttachments, type StageChrome, useCardDraft } from './notifications/ChatScreenStage';
import { ChatInputPanel } from './chat/shared/ChatInputPanel';
import { MarkdownRenderer } from './MarkdownRenderer';
import { normalizeTodos } from './chat/dialog/useChatTodo';
import { useAttachmentStorageKey } from '../stores/attachmentStore';
import type { SendMessageAttachmentInput } from '../api/runtime-api';


/** Progress and failure wording for the result line: "Cancelling EFTO-1…", "Cancel failed: …". */
const ACTION_WORDS = { send: ['Sending to', 'Send failed'], cancel: ['Cancelling', 'Cancel failed'], reassign: ['Reassigning', 'Reassign failed'], complete: ['Completing', 'Completion failed'] } as const;
/**
 * An employee that ended its turn with to-dos open. A typed line tells it what to
 * do; the screen opens to take over. Before acting, the
 * chat is checked again so a teammate who already got it going is not doubled.
 */
export function OversightStuckEmployee({ row, chrome = {}, onResolved, onSend }: {
  row: OpenTodoChat;
  chrome?: StageChrome;
  onResolved: () => void;
  /** Runs behind the next card instead of waiting here; a failure brings the card back. */
  onSend?: (task: () => Promise<void>, failureLabel?: string) => void;
}) {
  const todo = useNotificationTodo(row);
  const draftKey = `stuck:${row.sessionId}`;
  const [draft, setDraft] = useCardDraft(draftKey);
  // A saved draft reopens the input.
  const [messageOpen, setMessageOpen] = useState(() => Boolean(draft));
  const messageInputRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState<keyof typeof ACTION_WORDS | null>(null);
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);
  const request = useRef<{ text: string; id: string } | null>(null);
  const continueRequest = useRef<string | null>(null);
  const inFlight = useRef(false);
  const continueSubmitted = useRef(false);
  // Keep the card visible while the computer confirms completion or reassignment.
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
    if (!onSend) return false;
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
    if (inFlight.current || confirmed || continueSubmitted.current) return;
    const files = await readComposerAttachments(attachmentKey);
    if (inFlight.current || continueSubmitted.current) return;
    if (!text && !files.attachments.length) return;
    if (sendBehind(text, files.attachments)) { files.clear(); return; }
    await sendNow(text, files);
  };
  const sendContinue = () => {
    if (inFlight.current || confirmed || continueSubmitted.current) return;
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

  const locked = Boolean(busy || confirmed);
  // Cancel Task, Reassign and Mark Complete live behind Task Actions, as on every card.
  const more = useTaskMoreActions({ row, disabled: locked, onResolved: () => { clearCardDraft(draftKey); onResolved(); } });
  const card = (preview: ReactNode) => <>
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
      {preview}
    </div>
    <NotificationActions>
    <div className="space-y-2">
      {/* Task Actions at the bottom left on every card. The input stays out of the way until
          the person chooses Send Message, like Request changes on a review. */}
      <div className="flex flex-nowrap items-center gap-2">
        {more.trigger}
        <button type="button" disabled={locked} aria-expanded={messageOpen} className={`${glassButtonClass} ml-auto shrink-0`}
          onClick={() => {
            if (messageOpen) { setMessageOpen(false); return; }
            flushSync(() => setMessageOpen(true));
            messageInputRef.current?.focus();
          }}>Send Message</button>
        {taskId && <TaskContinueButton disabled={locked} className={`${glassButtonClass} ${glassPrimaryClass} shrink-0`} onClick={sendContinue} label="Continue Task" />}
      </div>
      {more.panel}
      {messageOpen && <div data-swipe-ignore className={notificationComposerClass}><ChatInputPanel {...notificationComposerProps} sessionId={sessionId}
        inputRef={messageInputRef}
        taskReassignment={<TaskReassignForm inline scope={scope} taskId={taskId} />}
        attachmentStorageKey={attachmentKey} followUpMessage={draft} onMessageChange={setDraft}
        onSendClick={() => void send()}
        followUpDisabled={locked} isLoadingOverride={busy === 'send'} placeholder="Tell it what to do…" /></div>}
      <ActionResultLine outcome={outcome} ticket={ticket} deviceId={deviceId} />
    </div>
    </NotificationActions>
  </>;

  return <ChatScreenStage scope={scope} top={chrome.top} onOpenScreen={chrome.onOpenScreen}
    card={card} />;
}
