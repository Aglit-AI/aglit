import {
  normalizeParticipantEmail,
  normalizeParticipantEmails,
  participantDisplayName,
} from '@aglit-ai/types';

import type { MiniChatParticipant } from '../stores/webChatDockStore';

export { normalizeParticipantEmail, normalizeParticipantEmails, participantDisplayName };

export const participantsFromSession = ({
  agentId,
  agentName,
  agentImageUrl,
  sessionContext,
  existing,
}: {
  agentId: string;
  agentName?: string | null;
  agentImageUrl?: string | null;
  sessionContext?: unknown;
  existing?: MiniChatParticipant[];
}): MiniChatParticipant[] => {
  const context =
    sessionContext && typeof sessionContext === 'object'
      ? (sessionContext as Record<string, unknown>)
      : null;
  const emails = normalizeParticipantEmails(context?.participantEmails);
  const assistant: MiniChatParticipant = {
    id: agentId,
    name: agentName?.trim() || existing?.find(item => item.id === agentId)?.name || 'Assistant',
    imageUrl: agentImageUrl ?? existing?.find(item => item.id === agentId)?.imageUrl ?? null,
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
