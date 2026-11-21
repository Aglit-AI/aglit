import type { ErrorInfo } from 'react';

/** Forward a React render failure to the React Native WebView host, if embedded. */
export const reportMobileWebViewRenderError = (error: Error, info: ErrorInfo): void => {
  const bridge = (
    window as typeof window & {
      ReactNativeWebView?: { postMessage?: (message: string) => void };
    }
  ).ReactNativeWebView;
  if (typeof bridge?.postMessage !== 'function') return;

  bridge.postMessage(
    JSON.stringify({
      type: 'webViewRuntimeError',
      message: error.message || 'React render failed',
      errorName: error.name || 'Error',
      stack: error.stack ?? null,
      componentStack: info.componentStack ?? null,
    })
  );
};
