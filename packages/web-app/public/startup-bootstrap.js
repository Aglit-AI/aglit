(() => {
  const host = window.location.hostname || '';
  const shouldShowSplash =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === 'app.aglit.ai' ||
    host.endsWith('.trycloudflare.com') ||
    host.startsWith('app.');

  if (shouldShowSplash) {
    document.documentElement.dataset.startupSplash = '1';
  }

  window.__AGLIT_SHOW_STARTUP_SPLASH__ = shouldShowSplash;
})();
