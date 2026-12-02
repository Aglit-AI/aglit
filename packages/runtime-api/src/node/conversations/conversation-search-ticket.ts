export function readConversationTicketId(sessionContext: unknown): string | undefined {
  if (!sessionContext || typeof sessionContext !== 'object') return undefined;
  const context = sessionContext as Record<string, unknown>;
  const task = context.task && typeof context.task === 'object'
    ? context.task as Record<string, unknown> : undefined;
  for (const value of [context.ticketId, context.ticket_id, task?.ticketId, task?.ticket_id]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

export function isExactConversationTicketMatch(query: string, ticketId?: unknown): boolean {
  const normalizedQuery = query.trim().toLowerCase();
  return Boolean(normalizedQuery) && typeof ticketId === 'string' &&
    ticketId.trim().toLowerCase() === normalizedQuery;
}
