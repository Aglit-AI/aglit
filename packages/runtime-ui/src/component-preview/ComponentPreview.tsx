import { Suspense, lazy, useState } from 'react';

import { GradientButton } from '../components/GradientButton';
import { PillButton } from '../components/PillButton';

const EmployeePreviewsPreview = lazy(() => import('./EmployeePreviewsPreview'));
const ProjectFolderPreview = lazy(() => import('./ProjectFolderPreview'));
const ProjectSurfacePreview = lazy(() => import('./ProjectSurfacePreview'));
const StorybookPreview = lazy(() => import('./StorybookPreview'));
const ToolPreviewsPreview = lazy(() => import('./ToolPreviewsPreview'));

const TaskStatesPreview = lazy(() => import('./TaskStatesPreview'));
const PageControlsPreview = lazy(() => import('./PageControlsPreview'));
const UserActionCardsPreview = lazy(() => import('./UserActionCardsPreview'));
const ProPlanPreview = lazy(() => import('./ProPlanPreview'));
const NotificationGesturesPreview = lazy(() => import('./NotificationGesturesPreview'));
const NotificationStagePreview = lazy(() => import('./NotificationStagePreview'));
const NotificationAttributionPreview = lazy(() => import('./NotificationAttributionPreview'));
const ApprovalCardPreview = lazy(() => import('./ApprovalCardPreview'));
const ToolDialogPreview = lazy(() => import('./ToolDialogPreview'));
const TerminalGroupPreview = lazy(() => import('./TerminalGroupPreview'));
const ConsoleSetupPreview = lazy(() => import('./ConsoleSetupPreview'));

export function ComponentPreview() {
  const [active, setActive] = useState('Tasks');
  const [clicks, setClicks] = useState(0);

  if (new URLSearchParams(window.location.search).get('surface') === 'notification-attribution') {
    return <Suspense fallback={<p>Loading notification preview…</p>}><NotificationAttributionPreview /></Suspense>;
  }

  if (new URLSearchParams(window.location.search).get('surface') === 'employee-previews') return <Suspense fallback={<p>Loading employee previews…</p>}><EmployeePreviewsPreview /></Suspense>;

  if (new URLSearchParams(window.location.search).get('surface') === 'project-folder') return <Suspense fallback={<p>Loading project picker…</p>}><ProjectFolderPreview /></Suspense>;

  if (new URLSearchParams(window.location.search).get('surface') === 'project-surface') return <Suspense fallback={<p>Loading project page…</p>}><ProjectSurfacePreview /></Suspense>;

  if (new URLSearchParams(window.location.search).get('surface') === 'storybook') return <Suspense fallback={<p>Opening storybook…</p>}><StorybookPreview /></Suspense>;

  if (new URLSearchParams(window.location.search).get('surface') === 'tool-dialog') return <Suspense fallback={<p>Loading tool dialog…</p>}><ToolDialogPreview /></Suspense>;
  if (new URLSearchParams(window.location.search).get('surface') === 'console-setup') return <Suspense fallback={<p>Loading setup…</p>}><ConsoleSetupPreview /></Suspense>;
  if (new URLSearchParams(window.location.search).get('surface') === 'terminal-group') return <Suspense fallback={<p>Loading live screens…</p>}><TerminalGroupPreview /></Suspense>;
  if (new URLSearchParams(window.location.search).get('surface') === 'approval-card') return <Suspense fallback={<p>Loading approval…</p>}><ApprovalCardPreview /></Suspense>;
  if (new URLSearchParams(window.location.search).get('surface') === 'notification-stage') return <Suspense fallback={<p>Loading notifications…</p>}><NotificationStagePreview /></Suspense>;
  if (new URLSearchParams(window.location.search).get('surface') === 'notification-gestures') return <Suspense fallback={<p>Loading gestures…</p>}><NotificationGesturesPreview /></Suspense>;
  if (new URLSearchParams(window.location.search).get('surface') === 'pro-plan') {
    return <Suspense fallback={<p>Loading Pro plan…</p>}><ProPlanPreview /></Suspense>;
  }

  if (new URLSearchParams(window.location.search).get('surface') === 'tool-previews') {
    return <Suspense fallback={<p>Loading tool previews…</p>}><ToolPreviewsPreview /></Suspense>;
  }

  if (new URLSearchParams(window.location.search).get('surface') === 'user-actions') {
    return (
      <Suspense fallback={<p>Loading action cards…</p>}>
        <UserActionCardsPreview />
      </Suspense>
    );
  }

  if (new URLSearchParams(window.location.search).get('surface') === 'tasks') {
    if (new URLSearchParams(window.location.search).get('viewport') === 'phone') {
      return (
        <main className="min-h-screen bg-slate-950 p-4 text-slate-100">
          <iframe title="Tasks at 390 CSS pixels" src="?surface=tasks" width={390} height={760} className="block border-0" />
        </main>
      );
    }
    return (
      <main className="min-h-screen bg-slate-950 p-4 text-slate-100">
        <Suspense fallback={<p>Loading task preview…</p>}>
          <TaskStatesPreview />
        </Suspense>
      </main>
    );
  }

  if (new URLSearchParams(window.location.search).get('surface') === 'page-controls') {
    return (
      <Suspense fallback={<p>Loading page controls…</p>}>
        <PageControlsPreview />
      </Suspense>
    );
  }

  return (
    <main className="min-h-screen bg-slate-950 px-6 py-12 text-slate-100">
      <div className="mx-auto max-w-6xl space-y-8">
        <header className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-sky-400">
            Component lab
          </p>
          <h1 className="text-3xl font-semibold">Aglit UI previews</h1>
          <p className="text-sm text-slate-400">
            Isolated renderer components with Vite Fast Refresh. No app startup or API session.
          </p>
        </header>
        <section className="space-y-4 rounded-2xl border border-slate-700 bg-slate-900/80 p-6">
          <h2 className="text-lg font-medium">PillButton</h2>
          <div className="flex flex-wrap gap-3">
            {['Tasks', 'Chats', 'Files'].map(label => (
              <PillButton
                key={label}
                active={active === label}
                count={label === 'Tasks' ? 12 : undefined}
                onClick={() => setActive(label)}
              >
                {label}
              </PillButton>
            ))}
          </div>
          <p className="text-xs text-slate-400">Selected: {active}</p>
        </section>
        <section className="space-y-4 rounded-2xl border border-slate-700 bg-slate-900/80 p-6">
          <h2 className="text-lg font-medium">GradientButton</h2>
          <div className="flex flex-wrap items-center gap-3">
            <GradientButton onClick={() => setClicks(value => value + 1)}>
              Primary action
            </GradientButton>
            <GradientButton variant="primary-light">Light action</GradientButton>
            <GradientButton variant="secondary">Secondary action</GradientButton>
            <GradientButton disabled>Unavailable</GradientButton>
          </div>
          <p className="text-xs text-slate-400">Primary clicks: {clicks}</p>
        </section>
        <section className="space-y-4 rounded-2xl border border-slate-700 bg-slate-900/80 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-medium">Task cards</h2>
              <p className="text-xs text-slate-400">
                Real TaskListPanel with local task states; no backend requests.
              </p>
            </div>
            <GradientButton variant="secondary" onClick={() => setActive('Task preview')}>
              Show task states
            </GradientButton>
          </div>
          {active === 'Task preview' ? (
            <Suspense fallback={<p className="text-sm text-slate-400">Loading task cards…</p>}>
              <TaskStatesPreview />
            </Suspense>
          ) : null}
        </section>
      </div>
    </main>
  );
}
