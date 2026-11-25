/**
 * The deliberate abort thrown by captureRemoteScope() in api/runtime-api.ts: the selected
 * device or signed-in account changed while a request was in flight, so its reply must not
 * be applied. It is not a failure. Drop the attempt and start again for the current scope.
 */
export function isRemoteScopeChangedAbort(error: unknown): boolean {
  if (!(error && typeof error === 'object')) return false;
  const { name, message } = error as { name?: string; message?: string };
  return name === 'AbortError' && message === 'Remote request scope changed';
}
