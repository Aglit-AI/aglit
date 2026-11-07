/** Retain the mobile document through suspension and transient HMR gaps. */
export function installMobileDevRefresh() {
  if (!import.meta.env.DEV || !import.meta.hot ||
      !(window as Window & { ReactNativeWebView?: unknown }).ReactNativeWebView) return;
  let connected = false;
  let disconnected = false;
  const onDisconnect = () => { disconnected = true; };
  const onConnect = () => {
    if (connected && disconnected) {
      // Missed updates may need recovery, but never discard a security-code flow.
      console.warn('[mobile-dev-refresh] Live source reconnected. Updates missed while disconnected may require a manual refresh after completing your current action.');
    }
    connected = true;
    disconnected = false;
  };
  import.meta.hot.on('vite:ws:disconnect', onDisconnect);
  import.meta.hot.on('vite:ws:connect', onConnect);
  import.meta.hot.dispose(() => {
    import.meta.hot?.off('vite:ws:disconnect', onDisconnect);
    import.meta.hot?.off('vite:ws:connect', onConnect);
  });
}
