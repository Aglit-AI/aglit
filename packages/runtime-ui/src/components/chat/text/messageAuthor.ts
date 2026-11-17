type PersistedSpeaker = {
  kind: 'agent' | 'user' | 'system' | 'unknown';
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
  return {
    id: speaker.id,
    displayName: speaker.displayName,
    role: speaker.role,
  };
};

/** Read persisted agent or human speaker metadata without inferring from prose or routes. */
export const getPersistedMessageSpeaker = (message: { metadata?: Record<string, unknown> }) =>
  readPersistedSpeaker(message, new Set(['agent', 'user', 'system', 'unknown']));

/** A generated preview has no sender. A projected message keeps its own provenance. */
export const resolveFallbackRequestMetadata = (
  hiddenMessage: { metadata?: Record<string, unknown> } | undefined,
  isTaskPreview: boolean
): Record<string, unknown> => {
  if (!hiddenMessage) return { source: isTaskPreview ? 'task_preview' : 'chat_preview' };
  const metadata = hiddenMessage.metadata;
  return {
    ...(metadata?.author ? { author: metadata.author } : {}),
    ...(typeof metadata?.source === 'string' ? { source: metadata.source } : {}),
    ...(typeof metadata?.sourceDetail === 'string' ? { sourceDetail: metadata.sourceDetail } : {}),
  };
};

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
  const source = typeof message.metadata?.source === 'string' ? message.metadata.source : '';
  if (speaker?.displayName) {
    return speaker.displayName;
  }
  // Native history can retain a display-only sender from its exact input envelope.
  // It is deliberately separate from metadata.author: no identity, source link,
  // manager role or authority may be inferred from user-controlled transcript text.
  const nativeSender = message.metadata?.nativeSender as Record<string, unknown> | undefined;
  if (!isAssistantMessage && typeof message.metadata?.nativeThreadId === 'string' &&
      typeof message.metadata?.nativeItemId === 'string' &&
      nativeSender && ['agent', 'user'].includes(String(nativeSender.kind)) &&
      typeof nativeSender.displayName === 'string' && nativeSender.displayName.trim() &&
      nativeSender.displayName.length <= 240) {
    return nativeSender.displayName.trim();
  }
  if (isAssistantMessage) {
    const name = agentName?.trim();
    return name || 'Assistant';
  }
  if (source === 'task_preview') return 'Task preview';
  if (source === 'chat_preview') return 'Chat preview';
  if (source === 'tool_rejection_reason') return 'Approval decision';
  if (source === 'agent_tool_withdrawal') return 'Agent';
  // The backend marks scheduler dispatches separately from authenticated authors.
  // Present their origin without inventing a person or changing persisted identity.
  if (source === 'p1_chat' && message.metadata?.sourceDetail === 'background_task_execution') {
    return 'Task automation';
  }
  // The viewer, requester and device account do not identify a historical sender.
  return 'Unknown sender';
};
