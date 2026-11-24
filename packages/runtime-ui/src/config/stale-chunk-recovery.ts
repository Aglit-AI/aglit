import { trackTopLoadingIfWaiting } from '../components/ui/top-loading-bar';
// A failed import or Fast Refresh exception does not establish document death.
// Let the nearest error boundary show the failure; never destroy live work in
// response to a transient network error or a development module update.
export const recoverStartupRenderError = (_error: Error, _hot: boolean, _target: Window = window): boolean => false;

const missingModuleMessage =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|loading chunk [\w-]+ failed/i;

/** Retry a module fetch without navigating away or rejecting a live Suspense tree. */
export async function retryTransientModuleLoad<T>(
  load: () => Promise<T>,
  reconnect = false
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await trackTopLoadingIfWaiting(load());
    } catch (error) {
      if (
        !(error instanceof Error) ||
        (error.name !== 'ChunkLoadError' && !missingModuleMessage.test(error.message)) ||
        (!reconnect && attempt > 0)
      ) {
        throw error;
      }
      const delayMs = Math.min(30_000, 500 * 2 ** Math.min(attempt++, 6));
      await new Promise<void>(resolve => setTimeout(resolve, delayMs));
    }
  }
}
