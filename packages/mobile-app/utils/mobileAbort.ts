/** React Native's pinned abort-controller exposes aborted, not throwIfAborted. */
export function throwIfMobileAborted(signal: Readonly<{aborted:boolean;reason?:unknown}>): void {
  if (!signal.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;
  const error = new Error('The operation was aborted');
  error.name = 'AbortError';
  throw error;
}
