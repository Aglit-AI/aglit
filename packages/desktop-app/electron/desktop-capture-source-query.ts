import { app } from 'electron';

// Configure the native capture backend before either main or supervisor starts.
require('./mac-screen-capture-compatibility.cjs').configureMacScreenCapture(app);

/** A caller timeout does not cancel Electron's native capture/permission request.
 * Keep the underlying request single-flight until it actually settles, even when
 * callers time out, so retries cannot stack OS consent prompts.
 */
export function createDesktopCaptureSourceQuery<Options, Result>(
  enumerate: (options: Options) => Promise<Result>,
  permission: () => string
): (options: Options, timeoutMs: number) => Promise<Result> {
  let pending: { key: string; promise: Promise<Result> } | null = null;
  return async (options, timeoutMs) => {
    if (permission() !== 'granted') {
      const error = new Error(
        'Screen Recording permission is required; approve it in System Settings.'
      );
      error.name = 'NotAllowedError';
      throw error;
    }
    const key = JSON.stringify(options);
    if (pending && pending.key !== key) {
      throw new Error(
        'A desktop capture request is still pending; finish the existing permission prompt.'
      );
    }
    if (!pending) {
      const startedAt = Date.now();
      const trace = (stage: string) => {
        if (process.env.AGLIT_DEV_CAPTURE_STARTUP === '1') {
          process.stderr.write(JSON.stringify({ kind: 'desktop-capture-source-query', stage, elapsedMs: Date.now() - startedAt }) + '\n');
        }
      };
      trace('start');
      const promise = Promise.resolve().then(() => enumerate(options));
      void promise.then(() => trace('ready'), () => trace('failed'));
      const request = { key, promise };
      pending = request;
      const clear = () => {
        if (pending === request) pending = null;
      };
      void promise.then(clear, clear);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending.promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error('Desktop capture request is still pending; no new request was started.')
              ),
            timeoutMs
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
