import palette from '../../types/src/appearance-palette.json';

/** Paint the original WebView document before the shared renderer/CSS arrives. */
export function buildMobileAppearanceBootstrap(expectedOrigin: string, fallbackDark: boolean): string {
  return `(function () {
    if (location.origin !== ${JSON.stringify(expectedOrigin)}) return true;
    var palettes = ${JSON.stringify(palette)};
    function preference() {
      try { var value = localStorage.getItem('aglit:appearance'); return value === 'light' || value === 'dark' ? value : 'system'; }
      catch (_) { return 'system'; }
    }
    function notify(value) {
      if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify({type:'aglit:appearance', preference:value}));
    }
    function initialize() {
      var root = document.documentElement;
      if (!root) return;
      var selected = preference();
      var systemDark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches : ${fallbackDark};
      var mode = selected === 'system' ? (systemDark ? 'dark' : 'light') : selected;
      root.style.colorScheme = mode;
      Object.keys(palettes[mode]).forEach(function (role) {
        var name = role.replace(/[A-Z]/g, function (letter) { return '-' + letter.toLowerCase(); });
        root.style.setProperty('--aglit-color-' + name, palettes[mode][role]);
        root.style.setProperty('--appearance-' + name, palettes[mode][role]);
      });
      root.style.backgroundColor = 'var(--aglit-color-canvas)';
      root.style.color = 'var(--aglit-color-text)';
      root.classList.toggle('dark', mode === 'dark');
      root.classList.toggle('light', mode === 'light');
      notify(selected);
    }
    window.__aglitReportMobileAppearance = function () { notify(preference()); };
    if (!window.__aglitMobileAppearanceSync) {
      window.__aglitMobileAppearanceSync = true;
      window.addEventListener('aglit:native-appearance-sync', function () { window.__aglitReportMobileAppearance(); });
    }
    if (!window.__aglitMobileAppearance) {
      window.__aglitMobileAppearance = true;
      window.addEventListener('aglit:appearance-change', function (event) {
        var value = event.detail && event.detail.preference;
        if (value === 'system' || value === 'light' || value === 'dark') notify(value);
      });
      document.addEventListener('DOMContentLoaded', initialize, {once:true});
    }
    initialize();
    return true;
  })();`;
}

/** Reconcile a retained document only when its native owner presents it again. */
export function buildMobileAppearanceSync(expectedOrigin: string): string {
  return `if (location.origin === ${JSON.stringify(expectedOrigin)}) window.dispatchEvent(new Event('aglit:native-appearance-sync'));true;`;
}
