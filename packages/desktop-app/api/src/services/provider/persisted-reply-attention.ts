type PersistedAssistantReply = {
  role: string;
  content: unknown;
  timestamp: string;
  sequence: number;
  hidden?: boolean;
  metadata?: Record<string, unknown>;
};

type ReplyAttention = {
  employeeId: string;
  sessionId: string;
  eventId: string;
  createdAt: string;
  text: string;
};

/** Publish only an original, persisted user-facing progress reply. Finals use completion delivery. */
export async function publishPersistedReplyAttention(
  scope: { employeeId: string; sessionId: string; enabled: boolean },
  entry: PersistedAssistantReply,
  publish: (reply: ReplyAttention) => Promise<void>
): Promise<void> {
  if (!scope.enabled || entry.hidden || entry.role !== 'assistant' ||
      entry.metadata?.messageType !== 'message' || entry.metadata?.fromProviderFinalAnswer === true ||
      typeof entry.content !== 'string' || !entry.content.trim() ||
      !Number.isFinite(Date.parse(entry.timestamp))) return;
  const messageId = entry.metadata?.messageId;
  await publish({
    employeeId: scope.employeeId,
    sessionId: scope.sessionId,
    eventId: typeof messageId === 'string' && messageId.trim()
      ? messageId : `${scope.sessionId}:${scope.employeeId}:message:${entry.sequence}`,
    createdAt: entry.timestamp,
    text: entry.content,
  });
}
