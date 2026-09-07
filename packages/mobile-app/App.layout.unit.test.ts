import fs from 'node:fs';
import path from 'node:path';

describe('authenticated mobile shell layout', () => {
  it('keeps the WebView full-frame while applying measured native content insets', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8');
    const authenticatedBranch = appSource.slice(appSource.indexOf('return (\n    <LinearGradient'));

    expect(authenticatedBranch).toContain("colors={['#000000', '#000000', '#000000']}");
    expect(authenticatedBranch).toContain(
      'style={[styles.authenticatedSafeArea, styles.mobileWebShellDark]}'
    );
    expect(authenticatedBranch).toContain(
      "style={mobileDesktopStreamFullscreen ? 'light' : 'dark'}"
    );
    expect(authenticatedBranch).toContain('backgroundColor="transparent"');
    expect(authenticatedBranch).toContain('translucent');
    expect(authenticatedBranch).toContain('style={styles.authenticatedSafeAreaProbe}');
    expect(authenticatedBranch).toContain('safeAreaInsets={authenticatedWebContentInset}');
    expect(appSource).not.toContain('NativeStatusBar');
    expect(appSource).not.toContain('Keyboard.addListener');
    expect(appSource).toContain('<SafeAreaView\n            style={[styles.safeAreaInset');

    const webViewSource = fs.readFileSync(
      path.resolve(__dirname, 'components/pages/MobileAuthenticatedWebViewPage.tsx'),
      'utf8'
    );
    expect(webViewSource).toContain("--aglit-native-safe-area-bottom', '${safeBottom}px'");
    expect(webViewSource).toContain(
      'bottom: calc(var(--aglit-native-safe-area-bottom) + 0.75rem) !important;'
    );
    expect(webViewSource).toContain('.aglit-new-chat-surface {');
    expect(webViewSource).toContain('padding-top: var(--aglit-native-safe-area-top) !important;');
    expect(webViewSource).toContain('.aglit-new-chat-drawer .chat-dialog-footer-theme,');
    expect(webViewSource).not.toContain(
      '#root {\n      box-sizing: border-box !important;\n      height: 100dvh !important;\n      min-height: 100dvh !important;\n      padding-top:'
    );
    expect(webViewSource).not.toContain('padding-bottom: var(--aglit-native-safe-area-bottom)');
    expect(webViewSource).toContain('touch-action: manipulation');
    expect(webViewSource).toContain('pointerEvents="auto"');
    expect(webViewSource).not.toContain("pointerEvents={isReady ? 'auto' : 'none'}");
    expect(webViewSource).not.toContain('mobileWebShellLoadingOverlay');
    expect(webViewSource).toContain("safeLeft > safeRight ? 'left'");
    expect(webViewSource).toContain("data-aglit-native-cutout-side='right'");
    expect(webViewSource).toContain('data-aglit-landscape-action-rail');
  });

  it('keeps the internal WebView debug overlay disabled outside explicit dev opt-in', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8');

    expect(appSource).toContain('const SHOW_WEBVIEW_DEBUG_OVERLAY = false;');
  });

  it('keeps the authenticated web shell cache enabled for fast cold restores', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, 'components/pages/MobileAuthenticatedWebViewPage.tsx'),
      'utf8'
    );

    expect(source).toContain('cacheEnabled');
    expect(source).toContain('cacheMode="LOAD_DEFAULT"');
    expect(source).not.toContain('cacheEnabled={false}');
  });

  it('reloads the authenticated WebView without destroying its native instance', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, 'components/pages/MobileAuthenticatedWebViewPage.tsx'),
      'utf8'
    );

    expect(source).toContain('webViewRef.current?.reload();');
    expect(source).not.toContain('key={`mobile-auth-webview-${reloadKey}`}');
  });

  it('does not send local Vite navigation through the protected session-sync API', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8');

    expect(appSource).toContain('haveSameOrigin(REMOTE_SURFACE_HOST_URL, API_BASE_URL)');
    expect(appSource).toContain('const sessionSyncSource = haveSameOrigin');
  });

  it('repairs remote sessions through the signed public API rather than the UI surface host', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8');

    expect(appSource).toContain('baseUrl: resolveRemoteRuntimeBaseUrlForDevice(null)');
    expect(appSource).not.toContain('baseUrl: REMOTE_SURFACE_HOST_URL');
  });

  it('does not disable an already-rendered WebView when only the chat target changes', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8');

    expect(appSource).not.toContain(
      'setIsMobileWebViewRenderReady(false);\n  }, [mobileWebChatStableTargetKey, webViewReloadKey]);'
    );
    expect(appSource).toContain(
      'onLoadStart={event => {\n          handleMobileWebViewRenderReady(false);'
    );
    expect(appSource).toContain('onLoadEnd={event => {');
    expect(appSource).toContain('handleMobileWebViewRenderReady(true);');
  });

  it('retains session route changes inside the current device and workspace', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8');
    const routeHandler = appSource.slice(
      appSource.indexOf('const handleMobileRemoteRouteChanged'),
      appSource.indexOf('const runtime =', appSource.indexOf('const handleMobileRemoteRouteChanged'))
    );

    expect(routeHandler.indexOf('setScopedChatTarget(nextScopedChatTarget)')).toBeGreaterThanOrEqual(
      0
    );
    expect(routeHandler.indexOf('if (!employeeScopeChanged)')).toBeGreaterThan(
      routeHandler.indexOf('setScopedChatTarget(nextScopedChatTarget)')
    );
    expect(routeHandler).toContain(
      'const durableRouteSessionId = normalizeDurableMobileChatSessionId(route.sessionId);'
    );
    expect(routeHandler).toContain('durableRouteSessionId ??');
    expect(routeHandler).toContain("route.view === 'computer' || route.view === 'terminal'");
    expect(routeHandler).toContain('previousScopedTarget.sessionId');
    expect(appSource).toContain("normalized.startsWith('stream-only-')");
  });

  it('does not restore a persisted chat session onto the new-chat landing', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8');
    const constantsSource = fs.readFileSync(
      path.resolve(__dirname, 'config/mobileAppConstants.ts'),
      'utf8'
    );
    const initialLinkHydration = appSource.slice(
      appSource.indexOf('void Linking.getInitialURL()'),
      appSource.indexOf('setInitialLinkHydrationReady(true)')
    );

    expect(constantsSource).toContain('ACTIVE_REMOTE_CHAT_TARGET_STORAGE_KEY');
    expect(appSource).toContain('const preservedSessionId =');
    expect(appSource).toContain('previousScopedTarget.sessionId');
    expect(appSource).toContain('persistScopedMobileChatTarget(nextScopedChatTarget);');
    expect(appSource).toContain('await openScopedChatUrl(initialUrl)');
    expect(initialLinkHydration).not.toContain('parsePersistedScopedMobileChatTarget');
    expect(initialLinkHydration).not.toContain('openScopedChatTarget(restoredTarget)');
    expect(appSource.indexOf('await openScopedChatUrl(initialUrl)')).toBeLessThan(
      appSource.indexOf('setInitialLinkHydrationReady(true)')
    );
  });
});
