/** Preserve the first event's deadline while coalescing updates for the same session. */
export const scheduleSessionNotification = (
  timers: Map<string, number>,
  sessionId: string,
  notify: () => void,
  delayMs: number
): void => {
  if (timers.has(sessionId)) return;
  const timer = window.setTimeout(() => {
    timers.delete(sessionId);
    notify();
  }, delayMs);
  timers.set(sessionId, timer);
};