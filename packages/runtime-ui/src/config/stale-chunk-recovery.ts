const RECOVERY_KEY = 'aglit:stale-chunk-reload-at';
const RECOVERY_COOLDOWN_MS = 60_000;

const requestStartupReload = (target: Window): boolean => {
  try {
    const now = Date.now();
    const saved = target.sessionStorage.getItem(RECOVERY_KEY);
    const previous = saved === null ? null : Number(saved);
    if (previous !== null && Number.isFinite(previous) && now - previous < RECOVERY_COOLDOWN_MS) return false;
    target.sessionStorage.setItem(RECOVERY_KEY, String(now));
    target.location.reload();
    return true;
  } catch { return false; }
};

export const recoverStartupRenderError = (error: Error, hot: boolean, target: Window = window): boolean => {
  const staleChunk = /ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(error.name + ': ' + error.message);
  // A development refresh can leave stale React hook/lazy-module state. The
  // shared cooldown permits one document reload; persistent failures stay visible.
  const staleHooks = hot && /Rendered (?:more|fewer) hooks|Should have a queue|Cannot create property 'current' on number|change in the order of Hooks/i.test(error.message);
  return (staleChunk || staleHooks) && requestStartupReload(target);
};

export const installStaleChunkRecovery = (target: Window = window): (() => void) => {
  const onPreloadError = () => { requestStartupReload(target); };
  target.addEventListener('vite:preloadError', onPreloadError);
  return () => target.removeEventListener('vite:preloadError', onPreloadError);
};
