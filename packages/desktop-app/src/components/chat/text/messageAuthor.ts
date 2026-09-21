import { participantDisplayName } from '@aglit-ai/types';

const UNKNOWN_SENDER = 'Unknown sender';
const UNKNOWN_USER_SOURCES = new Set(['tool_rejection_reason', 'manager_task_follow_up']);
const LOCAL_OPTIMISTIC_USER_SOURCES = new Set([
  'local_optimistic_text_send',
  'remote_new_chat_handoff',
  'remote_scoped_launch',
]);
const LOCAL_OPTIMISTIC_ID_PREFIX = 'local-optimistic-';

type PersistedSpeaker = {
  kind: 'agent' | 'user';
  id: string;
  displayName: string;
  role?: string;
};

const readPersistedSpeaker = (
  message: { metadata?: Record<string, unknown> },
  allowedKinds: ReadonlySet<string>
): PersistedSpeaker | null => {
  const value = message.metadata?.author;
  if (!value || typeof value !== 'object') return null;
  const author = value as Record<string, unknown>;
  if (
    typeof author.kind !== 'string' ||
    !allowedKinds.has(author.kind) ||
    typeof author.id !== 'string' ||
    !author.id.trim() ||
    typeof author.displayName !== 'string' ||
    !author.displayName.trim()
  ) {
    return null;
  }
  return {
    kind: author.kind as PersistedSpeaker['kind'],
    id: author.id,
    displayName: author.displayName,
    role: typeof author.role === 'string' ? author.role : undefined,
  };
};

/** Agent follow-up attribution. Do not treat human senders as agent follow-ups. */
export const getMessageAuthor = (message: { metadata?: Record<string, unknown> }) => {
  const speaker = readPersistedSpeaker(message, new Set(['agent']));
  if (!speaker) return null;
  return { id: speaker.id, displayName: speaker.displayName, role: speaker.role };
};

/** Read persisted agent or human speaker metadata without inferring from prose or routes. */
export const getPersistedMessageSpeaker = (message: { metadata?: Record<string, unknown> }) =>
  readPersistedSpeaker(message, new Set(['agent', 'user']));

export const resolveMessageSenderLabel = ({
  message,
  isAssistantMessage,
  agentName,
  requesterEmail,
}: {
  message: {
    id?: string;
    clientMessageId?: string;
    metadata?: Record<string, unknown>;
  };
  isAssistantMessage: boolean;
  agentName?: string | null;
  requesterEmail?: string | null;
}): string => {
  const speaker = getPersistedMessageSpeaker(message);
  if (speaker?.displayName) {
    return speaker.displayName;
  }
  if (isAssistantMessage) {
    const name = agentName?.trim();
    return name || 'Assistant';
  }
  const source = typeof message.metadata?.source === 'string' ? message.metadata.source : '';
  const isLocalOptimisticEcho = [message.id, message.clientMessageId].some(
    value => typeof value === 'string' && value.startsWith(LOCAL_OPTIMISTIC_ID_PREFIX)
  );
  if (LOCAL_OPTIMISTIC_USER_SOURCES.has(source) || isLocalOptimisticEcho) {
    return 'You';
  }
  if (UNKNOWN_USER_SOURCES.has(source)) {
    return UNKNOWN_SENDER;
  }
  if (requesterEmail) {
    return participantDisplayName(requesterEmail);
  }
  return UNKNOWN_SENDER;
};
