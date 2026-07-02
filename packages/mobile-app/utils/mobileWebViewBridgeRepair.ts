import type { MutableRefObject } from 'react';

import { injectSafeMobileJavaScript } from './mobileInjectedJavaScript';

type WebViewRef = MutableRefObject<{
  injectJavaScript?: (script: string) => void;
} | null>;

export function injectMobileWebViewBridgeRepair(
  webViewRef: WebViewRef | null | undefined,
  reason: string
): boolean {
  const target = webViewRef?.current;
  if (!target?.injectJavaScript) {
    return false;
  }

  return injectSafeMobileJavaScript(
    target,
    `bridge-repair:${reason}`,
    `
(function () {
  try {
    if (typeof window.__aglitMobileBridgeApply === 'function') {
      window.__aglitMobileBridgeApply();
    }
    if (typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('aglitMobileBridgeRuntimeUpdated'));
      window.dispatchEvent(new Event('resize'));
      window.dispatchEvent(new Event('orientationchange'));
    }
  } catch (error) {
    console.warn('aglit-mobile-bridge-repair-error', ${JSON.stringify(reason)}, error);
  }
})();
true;
  `
  );
}
