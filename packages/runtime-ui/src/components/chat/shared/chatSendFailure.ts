import { reportSendFailure } from '../../../utils/failureLog';

/**
 * A typed chat message whose delivery failed or could not be confirmed. The send path calls
 * notifyChatSendFailure once; the composer of that chat shows "Not sent" with the
 * reason on the line below its input and keeps the text.
 */
export type ChatSendFailureIds = {
  sessionId?: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
};
export const DELIVERY_UNCONFIRMED = 'Delivery unconfirmed. Check the conversation before retrying.';
type Listener = (reason: string, unconfirmed: boolean) => void;

/** Shown when a computer lets this person read a chat but refuses their message. */
export const SEND_REFUSED_BY_ROLE_REASON =
  'This computer refused your message. Your team role may not allow sending messages.';

const STATUS_LINE_403 = /^REST API error: 403(?: Forbidden)?\s*$/i;

/**
 * Reads the status and code of a failed send. `byRole` is true only for a plain 403 refusal:
 * the fixed 'not_authorized' answer, the team role answer, or a bare status line. A 401, a
 * stale sign-in token (csrf_invalid) and every other code keep their own wording. Callers
 * use `byRole` only for a chat they could already read, where sign-in is known to work.
 */
export function classifySendRefusal(error: unknown): { status: number | null; code: string | null; byRole: boolean } {
  const record = error && typeof error === 'object'
    ? (error as { status?: unknown; code?: unknown; body?: unknown; message?: unknown }) : null;
  const status = typeof record?.status === 'number' ? record.status : null;
  const body = record?.body && typeof record.body === 'object' ? (record.body as Record<string, unknown>) : null;
  const code = typeof record?.code === 'string' ? record.code
    : typeof body?.code === 'string' ? body.code
    : body?.error === 'team_role_forbidden' ? 'team_role_forbidden'
    : null;
  const byRole = status === 403 && (code === 'not_authorized' || code === 'team_role_forbidden' ||
    (code === null && typeof record?.message === 'string' && STATUS_LINE_403.test(record.message)));
  return { status, code, byRole };
}

const listeners = new Map<string, Set<Listener>>();

/** Logs one `[aglit-send-failed]` line. Returns false when no composer is showing that chat. */
export function notifyChatSendFailure(ids: ChatSendFailureIds, reason: string, unconfirmed = false): boolean {
  const record = reportSendFailure({ ...ids, reason });
  const sessionListeners = ids.sessionId ? listeners.get(ids.sessionId) : undefined;
  if (!sessionListeners?.size) return false;
  for (const listener of [...sessionListeners]) listener(record.reason, unconfirmed);
  return true;
}

export function subscribeChatSendFailure(sessionId: string, listener: Listener): () => void {
  const sessionListeners = listeners.get(sessionId) ?? new Set<Listener>();
  listeners.set(sessionId, sessionListeners);
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
    if (!sessionListeners.size && listeners.get(sessionId) === sessionListeners) listeners.delete(sessionId);
  };
}
