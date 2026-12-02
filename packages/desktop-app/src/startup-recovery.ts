// Keep recovery independent of the application's failed import graph and Vite's
// per-HTML inline-module cache, which is replaced during a graph reload.
if (import.meta.hot) {
  const retry = () => (window as Window & {
    __AGLIT_RETRY_FAILED_STARTUP__?: () => void;
  }).__AGLIT_RETRY_FAILED_STARTUP__?.();
  const beforeFullReload = () => (window as Window & {
    __AGLIT_MOBILE_STARTUP_MARK__?: (stage: string) => void;
  }).__AGLIT_MOBILE_STARTUP_MARK__?.('vite-full-reload');
  import.meta.hot.on('vite:afterUpdate',retry);
  import.meta.hot.on('vite:beforeFullReload', beforeFullReload);
  import.meta.hot.dispose(() => {
    import.meta.hot?.off('vite:afterUpdate',retry);
    import.meta.hot?.off('vite:beforeFullReload', beforeFullReload);
  });
}
