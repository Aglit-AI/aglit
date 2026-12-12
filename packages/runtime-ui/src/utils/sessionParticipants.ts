import {
  normalizeParticipantEmail,
  normalizeParticipantEmails,
  participantDisplayName,
} from '@aglit-ai/types';

import type { MiniChatParticipant } from '../stores/webChatDockStore';

export { normalizeParticipantEmail, normalizeParticipantEmails, participantDisplayName };

const readRequesterEmail = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = normalizeParticipantEmail(value);
  return normalized || null;
};

export const requesterEmailFromSession = (sessionContext: unknown): string | null => {
  const context =
    sessionContext && typeof sessionContext === 'object'
      ? (sessionContext as Record<string, unknown>)
      : null;
  if (!context) {
    return null;
  }

  const metadata =
    context.metadata && typeof context.metadata === 'object'
      ? (context.metadata as Record<string, unknown>)
      : null;
  const taskMetadata =
    context.taskMetadata && typeof context.taskMetadata === 'object'
      ? (context.taskMetadata as Record<string, unknown>)
      : null;
  const remoteAuth =
    context.remoteAuth && typeof context.remoteAuth === 'object'
      ? (context.remoteAuth as Record<string, unknown>)
      : null;

  return (
    readRequesterEmail(context.requestedByEmail) ??
    readRequesterEmail(metadata?.requestedByEmail) ??
    readRequesterEmail(taskMetadata?.requestedByEmail) ??
    readRequesterEmail(remoteAuth?.userEmail)
  );
};

export const ticketLabelFromSession = (sessionContext: unknown): string | null => {
  const context =
    sessionContext && typeof sessionContext === 'object'
      ? (sessionContext as Record<string, unknown>)
      : null;
  if (!context) {
    return null;
  }
  const task =
    context.task && typeof context.task === 'object'
      ? (context.task as Record<string, unknown>)
      : null;
  for (const value of [context.ticketId, context.ticket_id, task?.ticketId, task?.ticket_id]) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return null;
};

export const participantsFromSession = ({
  employeeId,
  agentName,
  agentImageUrl,
  sessionContext,
  existing,
}: {
  employeeId: string;
  agentName?: string | null;
  agentImageUrl?: string | null;
  sessionContext?: unknown;
  existing?: MiniChatParticipant[];
}): MiniChatParticipant[] => {
  const context =
    sessionContext && typeof sessionContext === 'object'
      ? (sessionContext as Record<string, unknown>)
      : null;
  const emails = [...new Set([
    ...normalizeParticipantEmails(context?.participantEmails),
    ...normalizeParticipantEmails(context?.squadParticipantEmails),
  ])];
  const assistant: MiniChatParticipant = {
    id: employeeId,
    name: agentName?.trim() || existing?.find(item => item.id === employeeId)?.name || 'Assistant',
    imageUrl: agentImageUrl ?? existing?.find(item => item.id === employeeId)?.imageUrl ?? null,
  };
  const emailParticipants = emails.map(email => ({
    id: email,
    name: participantDisplayName(email),
    imageUrl: null,
  }));
  const extras = (existing ?? []).filter(
    participant => participant.id !== assistant.id && !emails.includes(participant.id.toLowerCase())
  );
  return [assistant, ...emailParticipants, ...extras];
};
