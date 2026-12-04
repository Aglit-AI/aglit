import { Component, Suspense, lazy, useLayoutEffect, useMemo, useState, type ErrorInfo, type ReactNode } from 'react';

import { finishTasksPageTiming, startTasksPageTiming } from '../../utils/operationsTiming';
import { retryTransientModuleLoad } from '../../config/stale-chunk-recovery';
import { usePageStore } from '../../stores/pageStore';
import { useRemoteRouteStore } from '../../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../../stores/remoteScopeStore';
import { StartupPhaseStatus } from '../StartupPhaseStatus';
import { reportMobileWebViewRenderError } from '../../utils/mobileWebViewRenderError';

const loadTasksPage = () => retryTransientModuleLoad(() =>
  import('../../pages/TasksPage').then(module => ({ default: module.TasksPage }))
);

export function preloadTasksPage() {
  void loadTasksPage().catch(() => undefined);
}

class TasksLoadBoundary extends Component<{
  children: ReactNode;
  onRetry(): void;
  onBack(): void;
}, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() { return { failed: true }; }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[Tasks] Page failed', error, info.componentStack);
    reportMobileWebViewRenderError(error, info);
    finishTasksPageTiming('unhealthy');
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex h-full items-center justify-center bg-[#fbfbfc] p-6 text-neutral-950">
        <div className="max-w-sm space-y-3 text-center">
          <p role="alert">Couldn’t open tasks. Please try again.</p>
          <button type="button" onClick={this.props.onRetry}
            className="rounded-full bg-neutral-950 px-4 py-2 text-sm text-white">
            Retry tasks
          </button>
          <button type="button" onClick={this.props.onBack}
            className="block w-full text-sm underline underline-offset-4">
            Back to chats
          </button>
        </div>
      </div>
    );
  }
}

/** A failed task screen must leave navigation and existing chats available. */
export function DeferredTasksPage({ active, showWorkspaceHeader }: { active: boolean; showWorkspaceHeader: boolean }) {
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => active ? startTasksPageTiming() : undefined, [active, attempt]);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const TasksPage = useMemo(() => lazy(loadTasksPage), [attempt]);
  return (
    <TasksLoadBoundary key={attempt} onRetry={() => setAttempt(value => value + 1)}
      onBack={() => {
        if (useRemoteScopeStore.getState().enabled) {
          useRemoteRouteStore.getState().pushRoute({ view: 'new-chat', sessionId: null, mode: 'text' });
        }
        setCurrentView('new-chat');
      }}>
      <Suspense fallback={<StartupPhaseStatus label="Opening tasks" />}>
        <TasksPage active={active} showWorkspaceHeader={showWorkspaceHeader} />
      </Suspense>
    </TasksLoadBoundary>
  );
}
