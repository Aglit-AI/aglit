type PersistedSpeaker = {
  kind: 'agent' | 'user' | 'system' | 'unknown';
  id: string;
  displayName: string;
  role?: string;
  origin?: {kind?: string; title?: string; sessionId?: string; ticketId?: string};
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
    displayName: author.kind === 'agent' && author.id === 'local-sdk-operator' &&
      author.role === 'operator' && author.displayName === 'Local SDK operator'
      ? 'You'
      : author.displayName,
    role: typeof author.role === 'string' ? author.role : undefined,
    origin: author.origin && typeof author.origin === 'object' ? author.origin as PersistedSpeaker['origin'] : undefined,
  };
};

/** Agent follow-up attribution. Do not treat human senders as agent follow-ups. */
export const getMessageAuthor = (message: { metadata?: Record<string, unknown> }) => {
  const speaker = readPersistedSpeaker(message, new Set(['agent']));
  if (!speaker) return null;
  return {
    id: speaker.id,
    displayName: speaker.displayName,
    role: speaker.role,
  };
};

/** Read persisted agent or human speaker metadata without inferring from prose or routes. */
export const getPersistedMessageSpeaker = (message: { metadata?: Record<string, unknown> }) =>
  readPersistedSpeaker(message, new Set(['agent', 'user', 'system', 'unknown']));

export const resolveMessageSenderLabel = ({
  message,
  isAssistantMessage,
  agentName,
  knownUser,
}: {
  message: {
    id?: string;
    clientMessageId?: string;
    metadata?: Record<string, unknown>;
  };
  isAssistantMessage: boolean;
  agentName?: string | null;
  requesterEmail?: string | null;
  knownUser?: { id?: string; email?: string | null; firstName?: string | null; lastName?: string | null } | null;
}): string => {
  const speaker = getPersistedMessageSpeaker(message);
  const source = typeof message.metadata?.source === 'string' ? message.metadata.source : '';
  const author = message.metadata?.author as Record<string, unknown> | undefined;
  const attributedLabel = (name: string) => {
    const origin = speaker?.origin;
    if (!origin) return name;
    if (name.endsWith(' via CLI') && origin.sessionId) return `${name} · ${origin.sessionId}`;
    if (speaker?.kind === 'agent' && origin.kind === 'task') {
      return [name, origin.ticketId, origin.title].filter(Boolean).join(' · ');
    }
    return name;
  };
  if (!isAssistantMessage && author?.kind === 'user') {
    const id = typeof author.id === 'string' ? author.id.trim() : '';
    const email = typeof author.email === 'string' ? author.email.trim() : '';
    const name = typeof author.displayName === 'string' ? author.displayName.trim() : '';
    // Enrich only a retained sender identity that matches the known account.
    // Never assign the viewer/requester to a message with no identified sender.
    const matchesKnownUser = knownUser && (
      (id && id === knownUser.id) ||
      (knownUser.email && [id, email].some(value =>
        value && value.toLowerCase() === knownUser.email!.trim().toLowerCase()))
    );
    if (name && name !== id && name !== email) return attributedLabel(name);
    if (matchesKnownUser) {
      const knownName = [knownUser.firstName, knownUser.lastName].filter(Boolean).join(' ').trim();
      if (knownName) return knownName;
      if (knownUser.email?.trim()) return knownUser.email.trim();
    }
    if (name) return name;
    if (email) return email;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id)) return id;
  }
  if (speaker?.displayName && speaker.kind !== 'unknown') {
    return attributedLabel(speaker.displayName);
  }
  if (isAssistantMessage) {
    const name = agentName?.trim();
    return name || 'Assistant';
  }
  // A mixed realtime transcript identifies the channel, not the speaker.
  // Never attribute the whole room to the owner of its audio connection.
  if (source === 'native_voice_transcript') return 'Voice chat';
  if (source === 'tool_rejection_reason') return 'Approval decision';
  if (source === 'agent_tool_withdrawal') return 'Agent';
  if (source === 'user_tool_execution') return 'User';
  // The backend marks scheduler dispatches separately from authenticated authors.
  // Present their origin without inventing a person or changing persisted identity.
  if (source === 'p1_chat' && message.metadata?.sourceDetail === 'background_task_execution') {
    return 'Task automation';
  }
  // The viewer, requester and device account do not identify a historical sender.
  return 'Unknown sender';
};
