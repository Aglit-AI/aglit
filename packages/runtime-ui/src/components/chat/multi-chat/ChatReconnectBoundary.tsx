import { Component, type ErrorInfo, type ReactNode } from 'react';

/** A failed chat must not take its siblings down or require a manual retry. */
export class ChatReconnectBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode; onRetry?(): void },
  { failed: boolean }
> {
  state = { failed: false };
  private attempt = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private healthyTimer?: ReturnType<typeof setTimeout>;

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn('[WebChatDock] Reconnecting open chat', error, info.componentStack);
    clearTimeout(this.healthyTimer);
    const delayMs = Math.min(30_000, 1_000 * 2 ** Math.min(this.attempt++, 5));
    this.retryTimer = setTimeout(() => {
      this.props.onRetry?.();
      this.setState({ failed: false });
    }, delayMs);
  }

  componentDidUpdate() {
    if (!this.state.failed && this.attempt > 0 && !this.healthyTimer) {
      this.healthyTimer = setTimeout(() => {
        this.attempt = 0;
        this.healthyTimer = undefined;
      }, 60_000);
    }
    if (this.state.failed) {
      clearTimeout(this.healthyTimer);
      this.healthyTimer = undefined;
    }
  }

  componentWillUnmount() {
    clearTimeout(this.retryTimer);
    clearTimeout(this.healthyTimer);
  }

  render() {
    return this.state.failed ? this.props.fallback ?? null : this.props.children;
  }
}
