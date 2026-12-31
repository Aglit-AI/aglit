import { Component, type ReactNode } from 'react';

// Keep a failed render inside the preview. Retry remounts just its children.
export class PreviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 bg-neutral-900 p-4 text-sm text-white">
        <span>This preview stopped working.</span>
        <button type="button" className="rounded-md border px-3 py-2"
          onClick={() => this.setState({ failed: false })}>Retry preview</button>
      </div>
    );
  }
}
