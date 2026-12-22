import { NotificationActions } from './notifications/NotificationActions';
import { useEffect, useRef, useState } from 'react';
import { useNotificationTodo } from './notifications/ChatTodoButton';

import { RuntimeAPI, runtimeAPI } from '../api/runtime-api';
import { glassButtonClass, glassSecondaryClass } from './glass/LiquidGlass';
import { clearCardDraft, notificationComposerClass, notificationComposerProps, notificationMessageClass, readComposerAttachments, useCardDraft } from './notifications/ChatScreenStage';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ChatInputPanel } from './chat/shared/ChatInputPanel';
import { useAttachmentStorageKey } from '../stores/attachmentStore';
import type { OversightItem } from './approvalOversightModel';
import { reportActionFailure, reportLoadFailure } from '../utils/failureLog';

type Reply = Extract<OversightItem, { kind: 'reply' }>;

async function readWaitingChat(row: Pick<Reply, 'deviceId' | 'employeeId' | 'sessionId'>, signal: AbortSignal) {
  const response = await runtimeAPI.instance.getChat(row.sessionId, row.employeeId,
    { includeToolExecutions: false, messageLimit: 4 }, row.deviceId,
    { revalidateAuthorization: true, notificationRead: true, timeoutMs: 10_000, signal });
  const chat = response.conversation;
  if (response.success === false || !chat || chat.id !== row.sessionId ||
      chat.employeeId !== row.employeeId || chat.sessionContext?.deviceId !== row.deviceId) {
    throw new Error('The original chat could not be verified.');
  }
  if (!chat.sessionContext.awaitingUserMessage ||
      [...(chat.pendingApprovals ?? []), chat.pausedAction].some(item =>
        item?.type === 'manual' && item.status === 'pending')) {
    throw new Error('This reply request has changed. Reopen Notifications to see the current request.');
  }
  return chat;
}

export function OversightReply({ row, onBusyChange, onAnswered, onSkip, onSend }: {
  row: Reply;
  onBusyChange: (value: boolean) => void;
  onAnswered: () => void;
  onSkip?: () => void;
  /** Sends behind the next card instead of waiting here. */
  onSend?: (task: () => Promise<void>) => void;
}) {
  const todo = useNotificationTodo(row);
  const [reply, setReply] = useState<{
    deviceId: string; employeeId: string; sessionId: string; content: string;
  }>();
  const draftKey = `reply:${row.sessionId}`;
  const [draft, setDraft] = useCardDraft(draftKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const submission = useRef<{ text: string; id: string } | null>(null);
  const { deviceId, employeeId, sessionId } = row;
  // A notification can change while the previous prompt is still in memory.
  const ready = reply?.deviceId === deviceId && reply.employeeId === employeeId && reply.sessionId === sessionId;
  const prompt = ready ? reply.content : '';
  const attachmentKey = useAttachmentStorageKey(`notification-${sessionId}`, deviceId);

  useEffect(() => {
    const controller = new AbortController();
    void readWaitingChat({ deviceId, employeeId, sessionId }, controller.signal).then(chat => {
      if (controller.signal.aborted) return;
      const latest = [...(chat.messages ?? [])].reverse().find(item =>
        item.role === 'assistant' && !item.hidden && !item.toolUseId &&
        (item.messageType === 'message' || item.finalized === true));
      setReply({ deviceId, employeeId, sessionId, content: latest?.content ?? '' });
    }).catch(failure => {
      if (controller.signal.aborted) return;
      const reason = failure instanceof Error ? failure.message : 'Could not load this reply request.';
      reportLoadFailure({ what: 'notification-reply-request', reason, deviceId, employeeId, sessionId });
      setError(reason);
    });
    return () => controller.abort();
  }, [deviceId, employeeId, sessionId]);

  const send = async () => {
    const text = draft.trim();
    if (!ready || sending.current) return;
    const files = await readComposerAttachments(attachmentKey);
    const { attachments } = files;
    if (!text && !attachments.length) return;
    if (onSend) {
      files.clear();
      const id = crypto.randomUUID();
      onSend(async () => {
        const inventory = await runtimeAPI.listApprovalOversight(sessionId, employeeId, { deviceId });
        if (!inventory.items?.some(item => item.kind === 'reply' && item.id === row.id &&
            item.deviceId === deviceId && item.employeeId === employeeId && item.sessionId === sessionId)) {
          throw new Error('This reply request has changed.');
        }
        const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
        const result = await client.sendMessage(text, employeeId, sessionId, { deviceId, clientMessageId: id, attachments });
        if (!result.success || result.sessionId !== sessionId) throw new Error('The reply could not be confirmed.');
        clearCardDraft(draftKey);
      });
      return;
    }
    sending.current = true;
    setBusy(true);
    setError('');
    onBusyChange(true);
    try {
      const inventory = await runtimeAPI.listApprovalOversight(sessionId, employeeId, { deviceId });
      if (!inventory.items?.some(item => item.kind === 'reply' && item.id === row.id &&
          item.deviceId === deviceId && item.employeeId === employeeId && item.sessionId === sessionId)) {
        throw new Error('This reply request has changed. Reopen Notifications to see the current request.');
      }
      if (submission.current?.text !== text) submission.current = { text, id: crypto.randomUUID() };
      const client = new RuntimeAPI({ context: 'remote', employeeId, sessionId });
      const result = await client.sendMessage(text, employeeId, sessionId, {
        deviceId, clientMessageId: submission.current.id, attachments,
      });
      if (!result.success || result.sessionId !== sessionId) throw new Error('The reply could not be confirmed.');
      files.clear();
      onAnswered();
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message : 'Could not send your reply.';
      reportActionFailure({ what: 'notification-reply', reason, ticket: row.ticketId, deviceId, employeeId, sessionId });
      setError(reason);
    } finally {
      sending.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  };

  return <div className="space-y-3">
    {!ready && !error && <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">Loading reply request…</p>}
    {prompt && <div data-swipe-ignore className={notificationMessageClass}><MarkdownRenderer content={prompt} sessionResourceScope={{ deviceId, employeeId, sessionId }} /></div>}
    <NotificationActions>
    {<div data-swipe-ignore className={notificationComposerClass}><ChatInputPanel {...notificationComposerProps} todo={todo} sessionId={sessionId}
      attachmentStorageKey={attachmentKey} followUpMessage={draft} onMessageChange={setDraft}
      onSendClick={() => void send()} followUpDisabled={!ready || busy} isLoadingOverride={!ready || busy} placeholder="Reply…" /></div>}
    {ready && onSkip && <button type="button" disabled={busy} onClick={onSkip} className={`${glassButtonClass} ${glassSecondaryClass}`}>Skip</button>}
    {error && <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{error}</p>}
    </NotificationActions>
  </div>;
}
