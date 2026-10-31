type ForegroundResumeOptions = {
  delayMs?: number;
  idleTimeoutMs?: number;
  requireFocus?: boolean;
};

type ForegroundResumeHandle = {
  cancel: () => void;
};

const DEFAULT_RESUME_DELAY_MS = 350;
const DEFAULT_IDLE_TIMEOUT_MS = 1000;

const canRunForegroundWork = (requireFocus: boolean): boolean => {
  if (typeof document === 'undefined') {
    return true;
  }
  if (document.visibilityState === 'hidden') {
    return false;
  }
  if (requireFocus && typeof document.hasFocus === 'function' && !document.hasFocus()) {
    return false;
  }
  return true;
};

export function scheduleForegroundResume(
  callback: () => void,
  options: ForegroundResumeOptions = {}
): ForegroundResumeHandle {
  if (typeof window === 'undefined') {
    callback();
    return { cancel: () => undefined };
  }

  const delayMs = options.delayMs ?? DEFAULT_RESUME_DELAY_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const requireFocus = options.requireFocus !== false;
  let cancelled = false;
  let timeoutId: number | null = null;
  let idleId: number | null = null;

  const run = () => {
    if (cancelled || !canRunForegroundWork(requireFocus)) {
      return;
    }
    callback();
  };

  timeoutId = window.setTimeout(() => {
    timeoutId = null;
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(
        () => {
          idleId = null;
          run();
        },
        { timeout: idleTimeoutMs }
      ) as unknown as number;
      return;
    }
    run();
  }, delayMs);

  return {
    cancel: () => {
      cancelled = true;
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
        idleId = null;
      }
    },
  };
}
