import { useId, useRef, useState } from 'react';
import { useNotificationTodo } from './notifications/ChatTodoButton';
import { useQuery } from '@tanstack/react-query';
import { Hand } from 'lucide-react';
import { RuntimeAPI } from '../api/runtime-api';
import { executeTool } from '../hooks/useToolsAPI';
import { playHaptic } from '../utils/haptics';
import { secondaryApprovalActionClass } from './approvalActionStyles';
import { TaskReassignForm } from './tasks/TaskReassignForm';
import type { OpenTodoChat } from './approvalOversightModel';
import { ChatScreenStage, clearCardDraft, notificationComposerClass, notificationComposerProps, notificationMessageClass, readChatActivity, readComposerAttachments, type StageChrome, useCardDraft } from './notifications/ChatScreenStage';
import { ChatInputPanel } from './chat/shared/ChatInputPanel';
import { MarkdownRenderer } from './MarkdownRenderer';
import { useAttachmentStorageKey } from '../stores/attachmentStore';
import type { SendMessageAttachmentInput } from '../api/runtime-api';


async function readLatestEmployeeReply({ deviceId, employeeId, sessionId }: OpenTodoChat, signal: AbortSignal) {
  const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
  const messageLimit = 40;
  let messageOffset = 0;
  let messageCursor: string | undefined;
  while (true) {
    const result = await client.getChat(sessionId, employeeId, {
      compactHistory: true, includeToolExecutions: false, messageLimit, messageOffset, messageCursor,
    }, deviceId, { signal, silentReconnect: true, revalidateAuthorization: true });
    const conversation = result.conversation;
    if (result.success === false || conversation?.id !== sessionId || conversation.employeeId !== employeeId ||
      (conversation.sessionContext?.deviceId && conversation.sessionContext.deviceId !== deviceId)) {
      throw new Error('Could not load the employee reply.');
    }
    for (let index = conversation.messages.length - 1; index >= 0; index -= 1) {
      const message = conversation.messages[index];
      if (message.role !== 'assistant' || message.hidden ||
        (message.messageType !== 'message' && (message.messageType || message.finalized !== true))) continue;
      const reply = message.content.trim();
      if (reply) return reply;
    }
    const context = conversation.sessionContext;
    const nextOffset = context?.nextMessageOffset ?? messageOffset + conversation.messages.length;
    if (!context?.hasOlderMessages || nextOffset <= messageOffset) return null;
    messageOffset = nextOffset;
    messageCursor = context.nextMessageCursor ?? undefined;
  }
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
  const [busy, setBusy] = useState<'send' | 'cancel' | 'reassign' | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [transferPending, setTransferPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<{ text: string; id: string } | null>(null);
  const inFlight = useRef(false);
  const reassignPanel = useId();
  const { deviceId, employeeId, sessionId, taskId } = row;
  const scope = { deviceId, employeeId, sessionId };
  const attachmentKey = useAttachmentStorageKey(`notification-${sessionId}`, deviceId);
  // The computer sends the latest reply with its inventory; read it only when it did not.
  const latestReply = useQuery({
    queryKey: ['stuck-employee-reply', deviceId, employeeId, sessionId],
    enabled: row.lastReply === undefined,
    queryFn: ({ signal }) => readLatestEmployeeReply(row, signal),
    gcTime: 0,
    retry: false,
  });
  // The chat's activity when this card was shown: if it moves, someone else acted.
  const baseline = useQuery({
    queryKey: ['stuck-employee-activity', deviceId, employeeId, sessionId],
    queryFn: ({ signal }) => readChatActivity(scope, signal),
    gcTime: 0, staleTime: Infinity, retry: false,
  });
  const replyText = latestReply.data ?? (row.lastReply ? row.lastReply : null);
  /** False when a teammate already moved this chat on since the card was shown. */
  const stillStuck = async () => {
    if (!baseline.isSuccess) return true;
    const current = await readChatActivity(scope).catch(() => baseline.data);
    if (current === baseline.data) return true;
    setNotice('Someone else already got this employee going again.');
    onResolved();
    return false;
  };

  const runAction = async (action: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setError('');
    setNotice('');
    try { await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not complete the action.'); }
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
    if (inFlight.current || transferPending) return;
    const files = await readComposerAttachments(attachmentKey);
    if (!text && !files.attachments.length) return;
    if (sendBehind(text, files.attachments)) { files.clear(); return; }
    return sendNow(text, files);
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
    setNotice('Sent. The employee is continuing.');
    onResolved();
  });

  // The click is the decision: no extra confirmation, and with a queue the card moves on at once.
  // Cancelling is the person's decision about the task, so it is never skipped because the
  // chat showed activity since the card appeared. (That check dismissed the card without
  // cancelling, and the task came back: EFTO-393, 2026-11-25.)
  const cancel = async () => {
    if (!taskId) return;
    const result = await executeTool({ toolName: 'p1_task', args: {
      action: 'cancel', taskId, complete_session_id: sessionId,
    }, ...scope, x_aglit_ai_tool_reason: 'Cancel the task the person chose to cancel' });
    if (!result.success || result.data?.taskId !== taskId) throw new Error(result.error || 'Task cancellation could not be confirmed.');
  };
  const cancelTask = () => {
    if (!taskId || transferPending || inFlight.current) return;
    if (onSend) { playHaptic('success'); onSend(cancel); return; }
    void runAction('cancel', async () => { await cancel(); setNotice('Task completed; remaining to-dos cancelled.'); onResolved(); });
  };

  const locked = Boolean(busy || transferPending);
  const card = <>
    {chrome.header}
    <p className="text-xs font-medium text-[var(--aglit-color-secondary)]">
      Stopped with {row.openTodoCount} unfinished {row.openTodoCount === 1 ? 'to-do' : 'to-dos'}
    </p>
    {replyText && !latestReply.isError && <div data-swipe-ignore className={notificationMessageClass}>
      <MarkdownRenderer content={replyText} />
    </div>}
    <div data-swipe-ignore className={notificationComposerClass}><ChatInputPanel {...notificationComposerProps} todo={todo} sessionId={sessionId}
      attachmentStorageKey={attachmentKey} followUpMessage={draft} onMessageChange={setDraft}
      onSendClick={() => void send()}
      followUpDisabled={locked} isLoadingOverride={busy === 'send'} placeholder="Tell it what to do…" /></div>
    {notice && <p role="status" className="text-xs font-medium text-[var(--aglit-color-secondary)]">{notice}</p>}
    {error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{error}</p>}
    {taskId && <div className="space-y-2">
      {taskId && <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={locked} onClick={() => void cancelTask()} className={`min-w-0 ${secondaryApprovalActionClass}`}>
          {busy === 'cancel' ? 'Cancelling…' : 'Cancel task'}
        </button>
        <button type="button" aria-expanded={expanded} aria-controls={reassignPanel} disabled={Boolean(busy)}
          onClick={() => setExpanded(value => !value)} className={`min-w-0 ${secondaryApprovalActionClass}`}>
          <Hand size={13} className="mr-1 inline -translate-y-px" aria-hidden="true" />Reassign
        </button>
      </div>}
      {taskId && expanded && <div id={reassignPanel}>
        <TaskReassignForm scope={scope} taskId={taskId} disabled={Boolean(busy && busy !== 'reassign')}
          onBusyChange={value => { inFlight.current = value; setBusy(value ? 'reassign' : null); }}
          onPendingChange={setTransferPending} onCompleted={onResolved} onError={setError} onNotice={setNotice}
          onSend={onSend ? task => { playHaptic('success'); onSend(task); } : undefined} />
      </div>}
    </div>}
  </>;

  return <ChatScreenStage scope={scope} top={chrome.top} onOpenScreen={chrome.onOpenScreen}
    card={card} />;
}
