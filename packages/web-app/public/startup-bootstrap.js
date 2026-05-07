(() => {
  const host = window.location.hostname || '';
  const search = window.location.search || '';
  const params = new URLSearchParams(search);
  const workspaceId = (params.get('workspaceId') || '').trim();
  const useXaiBranding =
    host === 'xai.aglit.ai' ||
    host === 'xai.localhost' ||
    workspaceId === '46fb942c6f30c888a746928b04a33b7a';
  const shouldShowSplash =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === 'app.aglit.ai' ||
    host.endsWith('.trycloudflare.com') ||
    host.startsWith('app.');

  if (useXaiBranding) {
    document.title = 'xAI Workspace | Secure Computer Agent Workspace';
    const iconHref = `${window.location.origin}/xai-logo.ico`;
    const iconLink = document.querySelector('link[rel="icon"]');
    if (iconLink) {
      iconLink.setAttribute('href', iconHref);
    }

    let shortcutIcon = document.querySelector('link[rel="shortcut icon"]');
    if (!shortcutIcon) {
      shortcutIcon = document.createElement('link');
      shortcutIcon.setAttribute('rel', 'shortcut icon');
      document.head.appendChild(shortcutIcon);
    }
    shortcutIcon.setAttribute('href', iconHref);

    const appleTouchIcon = document.querySelector('link[rel="apple-touch-icon"]');
    if (appleTouchIcon) {
      appleTouchIcon.setAttribute('href', iconHref);
    }
  }

  if (shouldShowSplash) {
    document.documentElement.dataset.startupSplash = '1';
  }

  window.__AGLIT_SHOW_STARTUP_SPLASH__ = shouldShowSplash;
})();
