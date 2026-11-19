import type { ActiveSession } from '../hooks/internal/sseSubscriptionManager';

export function isWorkingChat(session: ActiveSession): boolean {
  if (!session.sessionId || !session.employeeId || session.prewarm ||
      session.awaitingUserMessage || session.turnEnded ||
      session.status === 'stopped' || session.status === 'ended' ||
      ['completed', 'interrupted', 'failed', 'cancelled'].includes(session.executionStatus ?? '')) return false;
  return Boolean(session.messageStreamActive || session.toolExecutionActive || session.hasPendingApproval ||
    session.providerProcessAlive || ['running', 'queued', 'resuming'].includes(session.executionStatus ?? ''));
}

/** Read only the authoritative initial frame, then release the stream. */
export async function readActiveChatSnapshot(
  response: Response,
  decode: (event: unknown) => Promise<unknown>,
  include: (session: ActiveSession) => boolean = session =>
    Boolean(session.hasPendingApproval || isWorkingChat(session))
): Promise<ActiveSession[]> {
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream'))
    throw new Error(`Active chat snapshot unavailable (${response.status})`);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error('Active chat snapshot ended before its initial frame');
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 2 * 1024 * 1024) throw new Error('Active chat snapshot frame too large');
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        if (!data) continue;
        const event = await decode(JSON.parse(data)) as { type?: string; sessions?: ActiveSession[] };
        if (event?.type === 'sessions' && Array.isArray(event.sessions)) return event.sessions.filter(include);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
