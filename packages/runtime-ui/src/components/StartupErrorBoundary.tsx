import { Component, type ErrorInfo, type ReactNode } from 'react';
import { recoverStartupRenderError } from '../config/stale-chunk-recovery';
import { reportMobileWebViewRenderError } from '../utils/mobileWebViewRenderError';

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
      <div className="flex min-h-screen items-center justify-center bg-[var(--aglit-color-canvas)] p-6 text-[var(--aglit-color-text)]">
        <div role="alert" className="max-w-sm space-y-3 text-center">
          <p>Aglit couldn’t finish loading. Please reload to try again.</p>
          <button
            type="button"
            className="rounded-full bg-[var(--aglit-color-primary)] px-4 py-2 text-sm text-[var(--aglit-color-on-primary)]"
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
        </div>
      </div>
    );
  }
}
