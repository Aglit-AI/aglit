(function () {
  const LOCAL_APP_HOSTNAME = 'console.aglit.app';
  const LOCAL_APP_PROTOCOL = 'https';
  const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0']);

  const log = function () {
    try {
      console.error.apply(
        console,
        ['[oauth-callback-bridge]'].concat(Array.prototype.slice.call(arguments))
      );
    } catch (_error) {
      // ignore logging failures
    }
  };

  const pathname = window.location.pathname || '';
  const isOAuthCallbackPath =
    pathname.startsWith('/oauth/callback') || pathname === '/auth/apple/callback';
  if (!isOAuthCallbackPath) {
    return;
  }

  const params = new URLSearchParams(window.location.search || '');
  const state = params.get('state') || '';
  const isFacebookDesktopFlow = state.indexOf('::facebook-desktop::') !== -1;
  const isFacebookNativeFlow = state.indexOf('::facebook-native::') !== -1;
  const code = params.get('code');
  const error = params.get('error');
  const hostname = (window.location.hostname || '').trim().toLowerCase();
  const isLoopbackHost = LOOPBACK_HOSTS.has(hostname);
  const isLocalAppHost =
    hostname === LOCAL_APP_HOSTNAME &&
    (window.location.port === '' || window.location.port === '443');
  const shouldBridgeToLocalAppHost =
    isLoopbackHost && !isLocalAppHost && (params.toString().length > 0 || pathname !== '/');

  log('loaded', {
    pathname: pathname,
    hostname: hostname,
    hasCode: Boolean(code),
    error: error || null,
    isFacebookDesktopFlow: isFacebookDesktopFlow,
    isFacebookNativeFlow: isFacebookNativeFlow,
    shouldBridgeToLocalAppHost: shouldBridgeToLocalAppHost,
  });

  if (shouldBridgeToLocalAppHost) {
    const target =
      LOCAL_APP_PROTOCOL +
      '://' +
      LOCAL_APP_HOSTNAME +
      pathname +
      window.location.search +
      window.location.hash;
    log('target-computed', { reason: 'local-app-host-oauth-bridge' });
    window.location.replace(target);
    return;
  }

  if ((!isFacebookDesktopFlow && !isFacebookNativeFlow) || (!code && !error)) {
    log('skipping', {
      reason:
        !isFacebookDesktopFlow && !isFacebookNativeFlow
          ? 'not-facebook-managed-flow'
          : 'missing-code-and-error',
    });
    return;
  }

  const nextParams = new URLSearchParams();
  if (code) {
    nextParams.set('code', code);
  }
  if (error) {
    nextParams.set('error', error);
  }
  nextParams.set('state', state);

  let target = '';
  if (isFacebookDesktopFlow) {
    const marker = '::facebook-desktop::';
    const markerIndex = state.indexOf(marker);
    const encodedConfig = markerIndex === -1 ? '' : state.slice(markerIndex + marker.length).trim();
    let port = (encodedConfig.split('::')[1] || '').trim();
    if (!/^\d+$/.test(port)) {
      port = '49217';
    }
    target = 'http://localhost:' + port + '/oauth/facebook/callback?' + nextParams.toString();
  } else {
    // Exact owned environment origins select the separately installed native app.
    // Preserve the production default for every other existing origin.
    const scheme = hostname === 'staging.aglit.ai' ? 'aglit-ai-staging' :
      hostname === 'dev.aglit.ai' || hostname === 'console.aglit.app' ? 'aglit-ai-dev' : 'aglit-ai';
    target = scheme + '://oauth/facebook/callback?' + nextParams.toString();
  }

  log('target-computed', { reason: 'managed-facebook-flow' });
  const tryAnchorClick = function () {
    log('attempt', { method: 'anchor-click' });
    const anchor = document.createElement('a');
    anchor.href = target;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    window.setTimeout(function () {
      if (anchor.parentNode) {
        anchor.parentNode.removeChild(anchor);
      }
    }, 0);
  };

  log('attempt', { method: 'location.replace' });
  window.location.replace(target);
  window.setTimeout(function () {
    if (window.location.pathname.indexOf('/oauth/callback') === 0) {
      log('still-on-callback', { method: 'location.replace' });
      try {
        log('attempt', { method: 'window.open' });
        window.open(target, '_self');
      } catch (_error) {
        log('window.open-threw', {
          message: _error && _error.message ? _error.message : String(_error),
        });
      }
    }
  }, 75);
  window.setTimeout(function () {
    if (window.location.pathname.indexOf('/oauth/callback') === 0) {
      log('still-on-callback', { method: 'window.open' });
      log('attempt', { method: 'location.assign' });
      window.location.assign(target);
    }
  }, 150);
  window.setTimeout(function () {
    if (window.location.pathname.indexOf('/oauth/callback') === 0) {
      log('still-on-callback', { method: 'location.assign' });
      tryAnchorClick();
    }
  }, 225);
  window.setTimeout(function () {
    if (window.location.pathname.indexOf('/oauth/callback') === 0) {
      log('failed-to-leave-callback');
    }
  }, 500);
})();
