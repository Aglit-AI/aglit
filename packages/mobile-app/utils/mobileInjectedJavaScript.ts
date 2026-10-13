import { TRUSTED_MOBILE_WEB_ORIGIN } from '../config/mobileWebViewSecurity';
import { guardMobileWebViewScript } from './mobileWebViewSecurity';

type MobileWebViewTarget =
  | {
      injectJavaScript?: (script: string) => void;
    }
  | null
  | undefined;

export function buildSafeMobileInjectedJavaScript(script: string, label: string): string {
  const labelJson = JSON.stringify(label);
  return guardMobileWebViewScript(`
(function () {
  try {
${script}
  } catch (error) {
    try {
      var message =
        error && typeof error.message === 'string' ? error.message : String(error);
      console.warn('aglit-mobile-injected-js-error', ${labelJson}, message);
      if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
        window.ReactNativeWebView.postMessage(
          JSON.stringify({
            type: 'mobileInjectedJavaScriptError',
            label: ${labelJson},
            message: message,
            stack: error && typeof error.stack === 'string' ? error.stack : null
          })
        );
      }
    } catch (reportError) {
      // ignore reporting failures
    }
  }
  return true;
})();
'true';
`, TRUSTED_MOBILE_WEB_ORIGIN);
}

export function injectSafeMobileJavaScript(
  target: MobileWebViewTarget,
  label: string,
  script: string
): boolean {
  if (!target?.injectJavaScript) {
    return false;
  }

  try {
    target.injectJavaScript(buildSafeMobileInjectedJavaScript(script, label));
    return true;
  } catch (error) {
    console.warn('[MobileWebView] Failed to inject JavaScript', { label, error });
    return false;
  }
}
