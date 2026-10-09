export type ManagedChromeExtensionExpectation = { extensionId: string; version: string };

export function managedChromeExtensionReadinessError(
  status: unknown,
  expected: ManagedChromeExtensionExpectation
): string | null {
  const live = status as {
    connected?: unknown;
    liveExtensionId?: unknown;
    extensionVersion?: unknown;
  } | null;
  if (live?.connected !== true) return 'Extension native messaging is not connected';
  if (live.liveExtensionId !== expected.extensionId) {
    return 'Live extension identity does not match the candidate managed extension';
  }
  if (live.extensionVersion !== expected.version) {
    return `Live extension version does not match candidate version ${expected.version}`;
  }
  return null;
}

/** Uses live native evidence only; prepared files and a different connected extension cannot pass. */
export async function waitForManagedChromeExtensionReadiness(options: {
  expected: ManagedChromeExtensionExpectation;
  readStatus: () => Promise<unknown>;
  timeoutMs: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<void> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const deadline = now() + options.timeoutMs;
  let lastError: string | null = null;
  while (true) {
    if (lastError && now() >= deadline) {
      throw new Error(`Managed Chrome extension readiness failed: ${lastError}`);
    }
    let error: string | null;
    try {
      error = managedChromeExtensionReadinessError(await options.readStatus(), options.expected);
    } catch (readError) {
      // The endpoint's per-read timeout must not cancel the longer live-adoption budget.
      // Authentication failures and other errors still propagate without retries.
      if (!(readError instanceof Error) || readError.name !== 'TimeoutError') throw readError;
      error = 'Extension status request timed out';
    }
    if (!error) return;
    lastError = error;
    if (now() >= deadline) throw new Error(`Managed Chrome extension readiness failed: ${error}`);
    await sleep(Math.min(options.pollMs ?? 2000, Math.max(0, deadline - now())));
  }
}
