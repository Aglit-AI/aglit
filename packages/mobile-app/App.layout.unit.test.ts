import fs from 'node:fs';
import path from 'node:path';

describe('authenticated mobile shell layout', () => {
  it('lets the authenticated WebView paint behind iPhone safe-area regions', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8');
    const authenticatedBranch = appSource.slice(appSource.indexOf('return (\n    <View style='));

    expect(authenticatedBranch).toContain(
      '<View style={[styles.authenticatedSafeArea, styles.mobileWebShellDark]}>'
    );
    expect(authenticatedBranch).not.toContain(
      '<SafeAreaView style={[styles.authenticatedSafeArea, styles.mobileWebShellDark]}>'
    );
    expect(appSource).toContain('<SafeAreaView\n            style={[styles.safeAreaInset');
  });

  it('keeps the internal WebView debug overlay disabled outside explicit dev opt-in', () => {
    const appSource = fs.readFileSync(path.resolve(__dirname, 'App.tsx'), 'utf8');

    expect(appSource).toContain(
      "const SHOW_WEBVIEW_DEBUG_OVERLAY =\n  __DEV__ && process.env.EXPO_PUBLIC_MOBILE_WEBVIEW_DEBUG_OVERLAY === '1';"
    );
  });
});
