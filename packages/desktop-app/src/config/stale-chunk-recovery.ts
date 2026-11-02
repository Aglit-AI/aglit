const RECOVERY_KEY = 'aglit:stale-chunk-reload-at';
const RECOVERY_COOLDOWN_MS = 60_000;

export const installStaleChunkRecovery = (target: Window = window): (() => void) => {
  const onPreloadError = (event: Event) => {
    event.preventDefault();
    const now = Date.now();
    const previous = Number(target.sessionStorage.getItem(RECOVERY_KEY));
    if (Number.isFinite(previous) && now - previous < RECOVERY_COOLDOWN_MS) return;
    target.sessionStorage.setItem(RECOVERY_KEY, String(now));
    target.location.reload();
  };
  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
};
