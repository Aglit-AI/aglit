import { Component, Suspense, lazy, useMemo, useState, type ComponentType, type ErrorInfo, type ReactNode } from 'react';
import { reportMobileWebViewRenderError } from '../../../utils/mobileWebViewRenderError';
import { Dialog } from '../../Dialog';
import { AgentSettingsLoadingDialog } from './AgentSettingsLoadingDialog';

class SettingsLoadBoundary extends Component<{ children: ReactNode; onClose(): void; onRetry(): void; title: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[Settings] Dialog failed', error, info.componentStack);
    reportMobileWebViewRenderError(error, info);
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <Dialog isOpen onClose={this.props.onClose} title={this.props.title} maxWidth="3xl" zIndex={100015}>
      <div className="space-y-3 p-5 text-sm">
        <p role="alert">Couldn’t load settings. Please try again.</p>
        <button type="button" onClick={this.props.onRetry} className="rounded-xl bg-neutral-900 px-4 py-3 font-semibold text-white">Try again</button>
      </div>
    </Dialog>;
  }
}

/** Settings loading and rendering failures stay inside their own dialog. */
export function DeferredSettingsDialog<P extends object>({ load, dialogProps, onClose, title = 'Employee Settings', headerIcon, loadingStatus }: {
  load(): Promise<{ default: ComponentType<P> }>; dialogProps: P; onClose(): void; title?: string;
  /** Loading placeholder only: match the dialog that replaces it. */
  headerIcon?: ReactNode; loadingStatus?: string;
}) {
  const [attempt, setAttempt] = useState(0);
  const Content = useMemo(() => lazy(async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([load(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Settings bundle load timed out')), 20000);
      })]);
    } finally { clearTimeout(timer); }
  }), [load, attempt]) as ComponentType<P>;
  return <SettingsLoadBoundary key={attempt} title={title} onClose={onClose} onRetry={() => setAttempt(value => value + 1)}>
    <Suspense fallback={<AgentSettingsLoadingDialog title={title} headerIcon={headerIcon} status={loadingStatus} onClose={onClose} />}><Content {...dialogProps} /></Suspense>
  </SettingsLoadBoundary>;
}
