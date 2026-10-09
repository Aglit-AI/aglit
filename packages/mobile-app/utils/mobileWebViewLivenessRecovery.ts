export const MOBILE_WEBVIEW_LIVENESS_TIMEOUT_MS = 2_500;

// Own only document liveness. The caller retains routing, authentication and remount ownership.
export function createMobileWebViewLivenessRecovery({
  inject,
  recover,
  exhausted,
  schedule = (callback, delay) => setTimeout(callback, delay),
  cancel = timer => clearTimeout(timer),
}: {
  inject: (script: string) => void;
  recover: () => void;
  exhausted: () => void;
  schedule?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
}) {
  const instance = `${Date.now()}-${Math.random()}`;
  let sequence = 0;
  let pending: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let deferredTermination = false;
  let recovered = false;
  let recovering = false;
  let disposed = false;

  const cancelProbe = () => {
    if (timer !== null) cancel(timer);
    timer = null;
    pending = null;
  };
  const requestRecovery = () => {
    cancelProbe();
    if (disposed) return;
    if (recovering) return;
    if (recovered) {
      exhausted();
      return;
    }
    recovered = true;
    recovering = true;
    recover();
  };
  return {
    processTerminated(active: boolean) {
      if (disposed) return;
      cancelProbe();
      if (active) requestRecovery();
      else deferredTermination = true;
    },
    foreground(canProbe: boolean, retryFailedDocument = false) {
      if (disposed) return;
      // Called only for a real background→active transition. Permit one new attempt
      // after a transient document failure, including a previously offline retry.
      if (retryFailedDocument) {
        deferredTermination = false;
        recovered = false;
        recovering = false;
        requestRecovery();
        return;
      }
      if (deferredTermination) {
        deferredTermination = false;
        requestRecovery();
        return;
      }
      if (!canProbe || pending !== null) return;
      const token = `${instance}-${++sequence}`;
      pending = token;
      timer = schedule(() => {
        if (pending === token) requestRecovery();
      }, MOBILE_WEBVIEW_LIVENESS_TIMEOUT_MS);
      try {
        inject(`(() => {
          const root = document.getElementById('root');
          if (document.readyState !== 'loading' && root && root.childElementCount > 0) {
            window.ReactNativeWebView?.postMessage(JSON.stringify({
              type: 'mobileWebViewLiveness', token: ${JSON.stringify(token)}
            }));
          }
          return true;
        })();`);
      } catch {
        requestRecovery();
      }
    },
    acknowledge(token: unknown) {
      if (disposed || pending === null || token !== pending) return false;
      cancelProbe();
      // A live document on a later foreground permits recovery from a new termination.
      recovered = false;
      recovering = false;
      return true;
    },
    cancelProbe,
    documentAlive() {
      cancelProbe();
      deferredTermination = false;
      recovered = false;
      recovering = false;
    },
    documentChanged() {
      cancelProbe();
      deferredTermination = false;
      recovering = false;
    },
    dispose() {
      disposed = true;
      deferredTermination = false;
      cancelProbe();
    },
  };
}
