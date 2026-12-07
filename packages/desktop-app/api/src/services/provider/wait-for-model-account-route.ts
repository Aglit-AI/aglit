import { setTimeout as wait } from 'node:timers/promises';
/** Retain the original turn while a selected team pool has no usable account.
 * Every attempt resolves through the ordinary owner, team and grant checks. */
export async function waitForModelAccountRoute<T>(resolve: () => Promise<T>, options: {
  signal: AbortSignal;
  checkCancelled(): void;
  onWaiting(): void;
}): Promise<T> {
  let announced = false;
  for (let attempt = 0; ; attempt++) {
    options.checkCancelled();
    options.signal.throwIfAborted();
    try {
      const route = await resolve();
      options.checkCancelled();
      options.signal.throwIfAborted();
      return route;
    }
    catch (error) {
      if ((error as { code?: string } | null)?.code !== 'model_account_wait') throw error;
      if (!announced) { options.onWaiting(); announced = true; }
    }
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
    // Stop and app shutdown remain responsive throughout the backoff.
    for (let elapsed = 0; elapsed < delay; elapsed += 1000) {
      options.checkCancelled();
      await wait(Math.min(1000, delay - elapsed), undefined, { signal: options.signal });
    }
  }
}
