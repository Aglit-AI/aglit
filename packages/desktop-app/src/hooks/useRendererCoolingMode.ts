import { useEffect, useMemo, useRef, useState } from 'react';

const DEFAULT_IDLE_TIMEOUT_MS = 45_000;
const IDLE_STATE_POLL_MS = 5_000;
const ACTIVITY_THROTTLE_MS = 1_000;

const isDocumentVisible = (): boolean =>
  typeof document === 'undefined' || document.visibilityState !== 'hidden';

const isWindowFocused = (): boolean =>
  typeof document === 'undefined' || typeof document.hasFocus !== 'function' || document.hasFocus();

type CoolingSnapshot = {
  hasFocus: boolean;
  isVisible: boolean;
  isIdle: boolean;
  coolingActive: boolean;
};

export function useRendererCoolingMode(idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS): CoolingSnapshot {
  const [lastActivityAt, setLastActivityAt] = useState(() => Date.now());
  const [hasFocus, setHasFocus] = useState<boolean>(() => isWindowFocused());
  const [isVisible, setIsVisible] = useState<boolean>(() => isDocumentVisible());
  const [now, setNow] = useState(() => Date.now());
  const lastActivityMarkAtRef = useRef(lastActivityAt);

  useEffect(() => {
    const markActivity = () => {
      const timestamp = Date.now();
      if (timestamp - lastActivityMarkAtRef.current < ACTIVITY_THROTTLE_MS) {
        return;
      }
      lastActivityMarkAtRef.current = timestamp;
      setLastActivityAt(timestamp);
      setNow(timestamp);
    };

    const refreshFocusAndVisibility = () => {
      setHasFocus(isWindowFocused());
      setIsVisible(isDocumentVisible());
      setNow(Date.now());
    };

    const interval = window.setInterval(() => {
      setNow(Date.now());
    }, IDLE_STATE_POLL_MS);

    window.addEventListener('focus', refreshFocusAndVisibility);
    window.addEventListener('blur', refreshFocusAndVisibility);
    window.addEventListener('keydown', markActivity, { passive: true });
    window.addEventListener('pointerdown', markActivity, { passive: true });
    window.addEventListener('pointermove', markActivity, { passive: true });
    window.addEventListener('wheel', markActivity, { passive: true });
    window.addEventListener('touchstart', markActivity, { passive: true });
    document.addEventListener('visibilitychange', refreshFocusAndVisibility);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshFocusAndVisibility);
      window.removeEventListener('blur', refreshFocusAndVisibility);
      window.removeEventListener('keydown', markActivity);
      window.removeEventListener('pointerdown', markActivity);
      window.removeEventListener('pointermove', markActivity);
      window.removeEventListener('wheel', markActivity);
      window.removeEventListener('touchstart', markActivity);
      document.removeEventListener('visibilitychange', refreshFocusAndVisibility);
    };
  }, []);

  return useMemo(() => {
    const isIdle = now - lastActivityAt >= Math.max(10_000, idleTimeoutMs);
    const coolingActive = !isVisible || !hasFocus || isIdle;
    return {
      hasFocus,
      isVisible,
      isIdle,
      coolingActive,
    };
  }, [hasFocus, idleTimeoutMs, isVisible, lastActivityAt, now]);
}
