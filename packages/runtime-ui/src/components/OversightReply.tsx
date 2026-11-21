import { useEffect, useRef, useState } from 'react';

import { RuntimeAPI, runtimeAPI } from '../api/runtime-api';
import { secondaryApprovalActionClass } from './approvalActionStyles';
import type { OversightItem } from './approvalOversightModel';

type Reply = Extract<OversightItem, { kind: 'reply' }>;

async function readWaitingChat(row: Pick<Reply, 'deviceId' | 'employeeId' | 'sessionId'>, signal: AbortSignal) {
  const response = await runtimeAPI.instance.getChat(row.sessionId, row.employeeId,
    { includeToolExecutions: false, messageLimit: 4 }, row.deviceId,
    { revalidateAuthorization: true, timeoutMs: 10_000, signal });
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

export function OversightReply({ row, onBusyChange, onAnswered, onSkip }: {
  row: Reply;
  onBusyChange: (value: boolean) => void;
  onAnswered: () => void;
  onSkip?: () => void;
}) {
  const [ready, setReady] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sending = useRef(false);
  const submission = useRef<{ text: string; id: string } | null>(null);
  const { deviceId, employeeId, sessionId } = row;

  useEffect(() => {
    const controller = new AbortController();
    void readWaitingChat({ deviceId, employeeId, sessionId }, controller.signal).then(chat => {
      if (controller.signal.aborted) return;
      const latest = [...(chat.messages ?? [])].reverse().find(item =>
        item.role === 'assistant' && !item.hidden && !item.toolUseId &&
        (item.messageType === 'message' || item.finalized === true));
      setPrompt(latest?.content ?? '');
      setReady(true);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load this reply request.');
    });
    return () => controller.abort();
  }, [deviceId, employeeId, sessionId]);

  const send = async () => {
    const text = draft.trim();
    if (!ready || !text || sending.current) return;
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
        deviceId, clientMessageId: submission.current.id,
      });
      if (!result.success || result.sessionId !== sessionId) throw new Error('The reply could not be confirmed.');
      onAnswered();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not send your reply.');
    } finally {
      sending.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  };

  return <div className="space-y-3">
    {!ready && !error && <p role="status" className="text-sm text-neutral-600">Loading reply request…</p>}
    {prompt && <p className="whitespace-pre-wrap break-words text-sm leading-6">{prompt}</p>}
    {ready && <form className="space-y-2" onSubmit={event => { event.preventDefault(); void send(); }}>
      <label className="block text-sm font-medium text-neutral-900">Your reply
        <textarea rows={3} value={draft} disabled={busy} onChange={event => setDraft(event.target.value)}
          className="mt-1 w-full rounded-lg border border-neutral-300 bg-white p-3 text-base text-neutral-950" />
      </label>
      <div className="flex items-center gap-2"><button type="submit" disabled={busy || !draft.trim()}
        className="min-h-10 rounded-lg bg-neutral-950 px-3 text-sm font-medium text-white disabled:opacity-50">
        {busy ? 'Sending…' : 'Send reply'}
      </button>{onSkip && <button type="button" disabled={busy} onClick={onSkip} className={secondaryApprovalActionClass}>Skip</button>}</div>
    </form>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
  </div>;
}
