import { reportSendFailure } from '../../../utils/failureLog';

/**
 * A typed chat message that did not reach the device. The send path calls
 * notifyChatSendFailure once; the composer of that chat shows "Not sent" with the
 * reason on the line below its input and keeps the text.
 */
export type ChatSendFailureIds = {
  sessionId?: string | null;
  employeeId?: string | null;
  deviceId?: string | null;
};
type Listener = (reason: string) => void;

const listeners = new Map<string, Set<Listener>>();

/** Logs one `[aglit-send-failed]` line. Returns false when no composer is showing that chat. */
export function notifyChatSendFailure(ids: ChatSendFailureIds, reason: string): boolean {
  const record = reportSendFailure({ ...ids, reason });
  const sessionListeners = ids.sessionId ? listeners.get(ids.sessionId) : undefined;
  if (!sessionListeners?.size) return false;
  for (const listener of [...sessionListeners]) listener(record.reason);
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
