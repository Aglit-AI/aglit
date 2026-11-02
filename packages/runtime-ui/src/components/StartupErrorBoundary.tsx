import { Component, type ErrorInfo, type ReactNode } from 'react';

const reportMobileWebViewRenderError = (error: Error, info: ErrorInfo): void => {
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
    if (import.meta.env.DEV && window.location.hostname === 'console.aglit.app') {
      const diagnostics = window as typeof window & { __AGLIT_ERROR_LOG__?: unknown[] };
      const errors = (diagnostics.__AGLIT_ERROR_LOG__ ??= []);
      if (errors.length < 20) {
        errors.push({ type: 'render', message: error.message, stack: error.stack });
        void fetch('/__aglit_dev_startup_error', {
          method: 'POST', credentials: 'omit', headers: {'content-type': 'application/json'},
          body: JSON.stringify({kind: 'error', message: `${error.name}: ${error.message}`.slice(0, 1800),
            file: `${error.stack || ''} ${info.componentStack || ''}`.slice(0, 500)}),
        }).catch(() => {});
      }
    }
    reportMobileWebViewRenderError(error, info);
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
