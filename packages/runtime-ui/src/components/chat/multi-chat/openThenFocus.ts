/**
 * Show the owning device's view right away and bring the exact tab or window forward
 * on that device in parallel. Waiting for the remote focus round trip before opening
 * anything left phones with a dead tap and then an error whenever the owning computer
 * answered slowly. A focus failure is still reported after the view is open.
 */
export async function openThenFocus({
  focus,
  onOpen,
  onFocusError,
  errorMessage = 'Unable to bring this target to the front. Reconnect the device and try again.',
}: {
  focus: () => Promise<boolean>;
  onOpen: () => void;
  onFocusError?: (message: string) => void;
  errorMessage?: string;
}): Promise<boolean> {
  let pending: Promise<boolean>;
  try {
    pending = focus();
  } catch {
    pending = Promise.resolve(false);
  }
  onOpen();
  const focused = await pending.catch(() => false);
  if (!focused) onFocusError?.(errorMessage);
  return focused;
}
