import { Component, type ErrorInfo, type ReactNode } from 'react';
import { recoverStartupRenderError } from '../config/stale-chunk-recovery';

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

/** A failed application chunk must leave a usable, metadata-free recovery surface. */
export class StartupErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const report = (window as typeof window & {
      __AGLIT_REPORT_STARTUP_ERROR__?: (message: string, stack: string) => void;
    }).__AGLIT_REPORT_STARTUP_ERROR__;
    report?.(`${error.name}: ${error.message}`, error.stack || info.componentStack || '');
    reportMobileWebViewRenderError(error, info);
    recoverStartupRenderError(error, Boolean(import.meta.hot));
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#fbfbfc] p-6 text-neutral-950">
        <div role="alert" className="max-w-sm space-y-3 text-center">
          <p>Aglit couldn’t finish loading. Please reload to try again.</p>
          <button
            type="button"
            className="rounded-full bg-neutral-950 px-4 py-2 text-sm text-white"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </div>
      </div>
    );
  }
}
