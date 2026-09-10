import { Component, type ReactNode } from 'react';

/** A failed application chunk must leave a usable, metadata-free recovery surface. */
export class StartupErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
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
