(function () {
  const LOCAL_APP_HOSTNAME = 'app.localhost';
  const LOCAL_APP_HOST_PORT = '8788';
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
  const isLocalAppHost = hostname === LOCAL_APP_HOSTNAME;
  const shouldBridgeToLocalAppHost =
    isLoopbackHost && !isLocalAppHost && (params.toString().length > 0 || pathname !== '/');

  log('loaded', {
    href: window.location.href,
    pathname: pathname,
    hostname: hostname,
    state: state,
    hasCode: Boolean(code),
    error: error || null,
    isFacebookDesktopFlow: isFacebookDesktopFlow,
    isFacebookNativeFlow: isFacebookNativeFlow,
    shouldBridgeToLocalAppHost: shouldBridgeToLocalAppHost,
  });

  if (shouldBridgeToLocalAppHost) {
    const target =
      'http://' +
      LOCAL_APP_HOSTNAME +
      ':' +
      LOCAL_APP_HOST_PORT +
      pathname +
      window.location.search +
      window.location.hash;
    log('target-computed', { target: target, reason: 'local-app-host-oauth-bridge' });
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
    target = 'aglit-ai://oauth/facebook/callback?' + nextParams.toString();
  }

  log('target-computed', { target: target });
  const tryAnchorClick = function () {
    log('attempt', { method: 'anchor-click', target: target });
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

  log('attempt', { method: 'location.replace', target: target });
  window.location.replace(target);
  window.setTimeout(function () {
    if (window.location.pathname.indexOf('/oauth/callback') === 0) {
      log('still-on-callback', { method: 'location.replace', href: window.location.href });
      try {
        log('attempt', { method: 'window.open', target: target });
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
      log('still-on-callback', { method: 'window.open', href: window.location.href });
      log('attempt', { method: 'location.assign', target: target });
      window.location.assign(target);
    }
  }, 150);
  window.setTimeout(function () {
    if (window.location.pathname.indexOf('/oauth/callback') === 0) {
      log('still-on-callback', { method: 'location.assign', href: window.location.href });
      tryAnchorClick();
    }
  }, 225);
  window.setTimeout(function () {
    if (window.location.pathname.indexOf('/oauth/callback') === 0) {
      log('failed-to-leave-callback', { href: window.location.href, target: target });
    }
  }, 500);
})();
