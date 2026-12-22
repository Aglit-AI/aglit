// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
import { useRef, useState } from 'react';

import { Check, Copy, Plus, Trash2 } from 'lucide-react';

import { buildRemoteAccessViewPath } from '../../../../packages/runtime-ui/src/config/api';
import type { TeamUiExtension } from '../../../../packages/runtime-ui/src/edition';
import { executeTool } from '../../../../packages/runtime-ui/src/hooks/useToolsAPI';
import { selectScopedConversation, useSessionConversationStore } from '../../../../packages/runtime-ui/src/stores/sessionConversationStore';
import { useWebChatDockStore } from '../../../../packages/runtime-ui/src/stores/webChatDockStore';
import {
  normalizeParticipantEmail,
  normalizeParticipantEmails,
  participantDisplayName,
  participantsFromSession,
  requesterEmailFromSession,
} from '../../../../packages/runtime-ui/src/utils/sessionParticipants';

/** People invited to one chat. */
export const SessionParticipantsTab: TeamUiExtension['SessionParticipantsTab'] = ({ sessionId, employeeId, deviceId, taskId }) => {
  const conversation = useSessionConversationStore(state => sessionId && employeeId
    ? selectScopedConversation(state.conversations, sessionId, { employeeId, deviceId }) : null);
  const emails = normalizeParticipantEmails(conversation?.sessionContext?.participantEmails);
  const creatorEmail = requesterEmailFromSession(conversation?.sessionContext);
  const squad = normalizeParticipantEmails(conversation?.sessionContext?.squadParticipantEmails);
  const invitedEmails = [...new Set([...emails, ...squad])].filter(value => value !== creatorEmail);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const savingRef = useRef(false);

  const mutateParticipant = async (action: 'add_participant' | 'remove_participant', value: string) => {
    if (!sessionId || !employeeId || !conversation || savingRef.current) return;
    savingRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const scope = { employeeId, deviceId: deviceId ?? undefined };
      const reason = action === 'add_participant' ? 'Invite chat participant from Console' : 'Remove chat participant from Console';
      const result = taskId && action === 'add_participant'
        ? await executeTool({ ...scope, toolName: 'p1_task',
            args: { action: 'add_participant', task_id: taskId, email: value },
            x_aglit_ai_tool_reason: reason })
        : await executeTool({ ...scope, toolName: 'p1_chat',
            args: action === 'add_participant'
              ? { action: 'add_participant', session_id: sessionId, employee_id: employeeId, email: value }
              : { action: 'remove_participant', session_id: sessionId, employee_id: employeeId, email: value },
            x_aglit_ai_tool_reason: reason });
      if (!result.success) throw new Error(result.error || 'Participant update failed.');
      const participantEmails = (result.data as { participant_emails?: unknown })?.participant_emails;
      if (!Array.isArray(participantEmails)) throw new Error('Could not read saved participants.');
      const savedEmails = normalizeParticipantEmails(participantEmails);
      const store = useSessionConversationStore.getState();
      const current = selectScopedConversation(store.conversations, sessionId, { employeeId, deviceId });
      if (current) store.updateConversation(sessionId, {
        ...current, sessionContext: { ...current.sessionContext, participantEmails: savedEmails },
      });
      const dock = useWebChatDockStore.getState();
      const chat = dock.chats.find(item => item.sessionId === sessionId && item.employeeId === employeeId &&
        (item.deviceId ?? null) === (deviceId ?? null));
      if (chat) dock.updateChat(chat, {
        participants: participantsFromSession({ employeeId, agentName: conversation.agentName,
          sessionContext: { participantEmails: savedEmails, squadParticipantEmails: squad },
          existing: chat.participants.filter(item => !normalizeParticipantEmail(item.id)),
        }),
      });
      setEmail('');
      setNotice(action === 'add_participant' ? 'Participant added.'
        : squad.includes(value) ? 'Invitation removed. This person still belongs to your squad.' : 'Participant removed.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Participant update failed.');
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  };

  const addParticipant = () => {
    const value = normalizeParticipantEmail(email);
    if (!value) { setError('Enter a valid email address.'); return; }
    if (emails.includes(value) || squad.includes(value)) { setError('This person is already in the chat.'); return; }
    void mutateParticipant('add_participant', value);
  };

  const copyLink = async () => {
    if (!sessionId || !deviceId || !employeeId) return;
    try {
      const url = new URL(buildRemoteAccessViewPath(deviceId, { page: 'chat', sessionId, employeeId }), window.location.origin);
      await navigator.clipboard.writeText(url.toString());
      setCopied(true);
    } catch { setError('Could not copy the chat link.'); }
  };

  return (
    <div className="space-y-3">
      <header>
        <h3 className="text-sm font-semibold text-neutral-950">People in this chat</h3>
        <p className="mt-1 text-xs text-neutral-500">Invite people by email so they can open and reply in this same chat.</p>
      </header>
      <form noValidate onSubmit={event => { event.preventDefault(); addParticipant(); }} className="flex gap-2">
        <input type="email" aria-label="Participant email" value={email}
          onChange={event => { setEmail(event.target.value); setError(''); }} disabled={busy || !conversation}
          className="h-10 min-w-0 flex-1 rounded-lg border border-neutral-300 bg-neutral-50 px-3 text-xs text-neutral-950 focus:border-neutral-950 focus:outline-none focus:ring-2 focus:ring-neutral-950/20 disabled:opacity-50" />
        <button type="submit" disabled={busy || !conversation} aria-label="Add participant"
          className="flex h-10 items-center gap-1 rounded-lg bg-neutral-950 px-3 text-xs font-semibold text-white hover:bg-neutral-800 disabled:opacity-50">
          <Plus className="h-3.5 w-3.5" />Add
        </button>
      </form>
      {error ? <p role="alert" className="text-xs text-red-600">{error}</p> : null}
      {notice ? <p role="status" className="text-xs text-neutral-600">{notice}</p> : null}
      <div className="max-h-56 space-y-1.5 overflow-y-auto">
        {creatorEmail ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2">
            <div className="min-w-0">
              <div className="truncate text-xs font-medium">{participantDisplayName(creatorEmail)}</div>
              <div className="truncate text-[11px] text-neutral-500">{creatorEmail}</div>
            </div>
            <span className="rounded-full bg-neutral-950 px-2 py-1 text-[10px] font-semibold text-white">Creator</span>
          </div>
        ) : null}
        {invitedEmails.length ? invitedEmails.map(value => (
          <div key={value} className="flex items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2">
            <div className="min-w-0"><div className="truncate text-xs font-medium">{participantDisplayName(value)}</div>
              <div className="truncate text-[11px] text-neutral-500">{value}</div></div>
            {squad.includes(value) && <span className="ml-auto text-xs text-neutral-500">Squad</span>}
            {emails.includes(value) && <button type="button" onClick={() => void mutateParticipant('remove_participant', value)} disabled={busy}
              aria-label={`Remove ${value}`} className="rounded-full p-2 text-neutral-500 hover:bg-neutral-200 disabled:opacity-50">
              <Trash2 className="h-3.5 w-3.5" />
            </button>}
          </div>
        )) : !creatorEmail ? <div className="rounded-xl border border-dashed border-neutral-200 p-8 text-center text-xs text-neutral-500">No invited emails yet.</div> : null}
      </div>
      <button type="button" onClick={() => void copyLink()} disabled={!sessionId || !deviceId}
        className="flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-neutral-300 text-xs font-semibold text-neutral-950 hover:bg-neutral-50 disabled:opacity-50">
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        {copied ? 'Link copied' : 'Copy chat link'}
      </button>
    </div>
  );
};
