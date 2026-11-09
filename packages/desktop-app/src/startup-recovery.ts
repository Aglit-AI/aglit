// Keep recovery independent of the application's failed import graph and Vite's
// per-HTML inline-module cache, which is replaced during a graph reload.
if (import.meta.hot) {
  const retry = () => (window as Window & {
    __AGLIT_RETRY_FAILED_STARTUP__?: () => void;
  }).__AGLIT_RETRY_FAILED_STARTUP__?.();
  import.meta.hot.on('vite:afterUpdate',retry);
  import.meta.hot.dispose(() => import.meta.hot?.off('vite:afterUpdate',retry));
}
