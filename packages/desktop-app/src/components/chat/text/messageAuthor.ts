const LOCAL_OPTIMISTIC_USER_SOURCES = new Set([
  'local_optimistic_text_send',
  'local_optimistic_user_send',
  'remote_new_chat_handoff',
  'remote_scoped_launch',
]);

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
    if (speaker.kind === 'agent' && !isAssistantMessage) {
      return `${speaker.displayName} · Agent follow-up`;
    }
    return speaker.displayName;
  }
  if (isAssistantMessage) {
    const name = agentName?.trim();
    return name || 'Assistant';
  }
  const source = typeof message.metadata?.source === 'string' ? message.metadata.source : '';
  // The backend marks scheduler dispatches separately from authenticated authors.
  // Present their origin without inventing a person or changing persisted identity.
  if (source === 'p1_chat' && message.metadata?.sourceDetail === 'background_task_execution') {
    return 'Task automation';
  }
  if (LOCAL_OPTIMISTIC_USER_SOURCES.has(source)) {
    return 'You';
  }
  // A task requester is the audience, not evidence of who sent this message.
  // Legacy coordination and client IDs without provenance must not impersonate them.
  return 'Unknown sender';
};
