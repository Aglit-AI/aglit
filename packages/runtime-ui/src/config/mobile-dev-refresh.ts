/** Vite cannot replay updates missed while iOS suspends a WebView. */
export function installMobileDevRefresh() {
  if (!import.meta.env.DEV || !import.meta.hot ||
      !(window as Window & { ReactNativeWebView?: unknown }).ReactNativeWebView) return;
  let connected = false;
  let disconnected = false;
  let backgroundAt = 0;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reload = () => {
    if (!pending || document.visibilityState === 'hidden') return;
    // Give active typing a chance to finish before replacing the document.
    const element = document.activeElement;
    if (element instanceof HTMLElement &&
        (element.matches('input,textarea') || element.isContentEditable)) return;
    pending = false;
    window.location.reload();
  };
  const schedule = () => {
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(reload, 1500);
  };
  const stateChanged = (event: Event) => {
    const state = (event as CustomEvent<{ state?: string }>).detail?.state;
    if (state && state !== 'active') {
      if (!backgroundAt) backgroundAt = Date.now();
    } else if (state === 'active') {
      // WebKit may suspend the socket without delivering a disconnect event.
      if (backgroundAt && Date.now() - backgroundAt > 30_000) schedule();
      backgroundAt = 0;
    }
  };
  const onDisconnect = () => { disconnected = true; };
  const onConnect = () => {
    if (connected && disconnected) schedule();
    connected = true;
    disconnected = false;
  };
  const onBlur = () => { if (pending) { clearTimeout(timer); timer = setTimeout(reload, 500); } };
  import.meta.hot.on('vite:ws:disconnect', onDisconnect);
  import.meta.hot.on('vite:ws:connect', onConnect);
  window.addEventListener('aglitMobileAppStateChange', stateChanged);
  window.addEventListener('focusout', onBlur);
  import.meta.hot.dispose(() => {
    clearTimeout(timer);
    import.meta.hot?.off('vite:ws:disconnect', onDisconnect);
    import.meta.hot?.off('vite:ws:connect', onConnect);
    window.removeEventListener('aglitMobileAppStateChange', stateChanged);
    window.removeEventListener('focusout', onBlur);
  });
}
