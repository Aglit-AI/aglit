import type { SharedProject } from './useNewChatProjectDirectory';
import { type ReactNode, useEffect, useState } from 'react';
import { ArrowLeft, ChevronDown, Folder, Plus } from 'lucide-react';
import { Dialog } from '../../Dialog';
import { DialogTabs } from '../../DialogTabs';
import { ManagementSettings } from '../../settings/ManagementSettings';
import { MiddleEllipsis } from '../../ui/MiddleEllipsis';
import { DevSwarmReview } from './DevSwarmReview';
import { featureMergeMessage } from './featureMerge';
import { ProjectWiki } from './ProjectWiki';
import { ProjectDashboard } from './ProjectDashboard';
import { ProjectIncidents } from './ProjectIncidents';
import { DevSwarmSetup } from './DevSwarmSetup';
import { MergeSteps } from './MergeSteps';
import { featureQaMessage } from './feature-qa';
import { ProjectPickerButton } from './NewChatProjectCard';
import { ProjectDirectoryPicker } from './ProjectDirectoryPicker';
import { ProjectConfirmationPrompt } from './ProjectConfirmation';
import { ProjectRemoval } from './ProjectRemoval';
import { projectName } from './projectDirectory';
import { rememberProjectsHost } from '../../../utils/appNavigation';
import { ChatWorkspaceControls } from './ChatWorkspaceControls';

type Props = {
  employeeId: string | null;
  deviceId?: string;
  teamId?: string;
  path: string | null;
  projectLabel?: string;
  projectId?: string;
  projects?: string[];
  /** The signed-in account owns the project's source computer: Synchronize and Merge All. */
  ownsSource?: boolean;
  /** The signed-in account owns the selected computer: Remove project. */
  ownsDevice?: boolean;
  preferenceError?: string;
  supported?: boolean;
  standalone?: boolean;
  employeeSelector?: ReactNode;
  onSelect(path: string, project?: SharedProject): void;
  onCommitLocalChanges?(path: string): Promise<void>;
  onStartProjectChat?: import('./ReviewChatProgress').StartReviewChat;
  /** Opens the project chat with the message in the composer, unsent. */
  onPrefillProjectChat?(path: string, message: string): Promise<void>;
  reviewActionScope: string;
  onAskOncall?(): void;
  askingOncall?: boolean;
  // Beside a chat the tab is not part of the chat URL; start on this ?view= value instead.
  besideChatView?: string;
  onClose(): void;
};

const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--aglit-color-border)] px-3 py-2 text-sm text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';
const projectViews = ['Setup', 'Review', 'Pipelines', 'Wiki', 'Dashboard', 'Incidents'] as const;

function readProjectView(requested?: string | null): typeof projectViews[number] {
  const view = requested ?? new URLSearchParams(window.location.search).get('view');
  if (view === 'pipelines') return 'Pipelines';
  if (view === 'wiki') return 'Wiki';
  if (view === 'dashboard') return 'Dashboard';
  if (view === 'incidents') return 'Incidents';
  if (view === 'setup' || view === 'credentials') return 'Setup';
  return 'Review';
}

export function ProjectSyncDialog({ employeeId, deviceId, teamId, path, projectLabel, projectId, projects = [], ownsSource = true, ownsDevice = true, preferenceError, supported = true, standalone = false, employeeSelector, onSelect, onCommitLocalChanges, onStartProjectChat, onPrefillProjectChat, reviewActionScope, onAskOncall, askingOncall = false, besideChatView, onClose }: Props) {
  const [projectView, setProjectView] = useState(() => readProjectView(besideChatView));
  const urlScoped = standalone && besideChatView === undefined;
  const [projectPicker, setProjectPicker] = useState<'select' | 'add' | null>(null);
  useEffect(() => {
    if (!urlScoped) return;
    // Notification taps and Back can change tabs while this page stays mounted.
    const syncProjectView = () => {
      if (/^\/projects\/*$/.test(window.location.pathname)) {
        const nextView = readProjectView();
        setProjectView(nextView);
      }
    };
    window.addEventListener('popstate', syncProjectView);
    return () => window.removeEventListener('popstate', syncProjectView);
  }, [urlScoped]);
  useEffect(() => {
    if (standalone && employeeId && deviceId && path && !preferenceError) rememberProjectsHost(deviceId);
  }, [standalone, employeeId, deviceId, path, preferenceError]);
  useEffect(() => {
    // /projects?project=<path> (from Notifications → Deploys) opens that project once.
    if (!urlScoped || !employeeId || projects.length === 0) return;
    const url = new URL(window.location.href), requested = url.searchParams.get('project');
    if (!requested) return;
    url.searchParams.delete('project');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    if (requested !== path && projects.includes(requested)) onSelect(requested);
  }, [urlScoped, employeeId, path, projects, onSelect]);
  useEffect(() => {
    // Chats started from a tab return to it with Back, so the tab lives in the URL.
    if (!urlScoped) return;
    const url = new URL(window.location.href), value = projectView.toLowerCase();
    if (url.searchParams.get('view') === value) return;
    url.searchParams.set('view', value);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
  }, [urlScoped, projectView]);
  const [view, setView] = useState<'changes' | 'projects' | 'new'>(path ? 'changes' : 'projects');
  const [previousView, setPreviousView] = useState<'changes' | 'projects'>(path ? 'changes' : 'projects');
  useEffect(() => {
    // The composer must release the keyboard before this full-page dialog opens.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, []);
  useEffect(() => {
    if (standalone && path) setView(previous => previous === 'projects' ? 'changes' : previous);
  }, [standalone, path]);
  const back = () => setView(view === 'new' ? previousView : path ? 'changes' : 'projects');
  const select = (next: string, project?: SharedProject) => { onSelect(next, project); setView('changes'); setProjectPicker(null); };

  const header = <div className="border-b border-[var(--aglit-color-border)] px-4 py-3 sm:pr-12">
      <div className="flex flex-wrap items-center gap-2">
        {view !== 'changes' && path && <button type="button" onClick={back} className={button} aria-label={standalone ? 'Back to project' : 'Back to changes'}><ArrowLeft size={16} /></button>}
        <button type="button" onClick={() => setView(view === 'projects' && path ? 'changes' : 'projects')}
          aria-label="Switch project" aria-expanded={view === 'projects'} className={`${button} min-w-0 flex-1 justify-start`}>
          <Folder size={16} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left font-semibold">{path ? projectLabel || projectName(path) : 'Choose project'}</span>
          <ChevronDown size={14} className="shrink-0" />
        </button>
        <button type="button" onClick={() => { if (view !== 'new') setPreviousView(view); setView('new'); }} className={button}><Plus size={16} />Add project</button>
      </div>
      {path && <MiddleEllipsis text={path} className="mt-2 block text-xs text-[var(--aglit-color-secondary)]" />}
    </div>;
  const error = preferenceError && <>
    <p role="alert" className="px-4 pt-3 text-sm text-[var(--aglit-color-danger)]">{preferenceError}</p>
    <ProjectConfirmationPrompt className="mx-4 mt-3" />
  </>;
  const review = path && employeeId && <div hidden={standalone ? projectView !== 'Review' : view !== 'changes'} className={standalone ? 'space-y-4 py-4' : 'space-y-4 px-4 py-4 sm:px-6'}>
      {standalone && <MergeSteps key={reviewActionScope} reviewActionScope={reviewActionScope} path={path}
        active={projectView === 'Review'} ownerActions={ownsSource} onStartProjectChat={onStartProjectChat}
        review={<DevSwarmReview key={`${employeeId}:${deviceId ?? ''}:${path}`} employeeId={employeeId} deviceId={deviceId} teamId={teamId} path={path} onClose={onClose} embedded collapseLocalChanges onCommitLocalChanges={onCommitLocalChanges}
          onMergeFeature={onStartProjectChat ? request => onStartProjectChat(path, featureMergeMessage(request), undefined, 'beside-projects') : undefined}
          onQaTest={onStartProjectChat ? (request, onStarted) => onStartProjectChat(path, featureQaMessage(projectLabel || projectName(path), path, request), onStarted, 'beside-projects') : undefined} />} />}
      {!standalone && <DevSwarmReview key={`${employeeId}:${deviceId ?? ''}:${path}`} employeeId={employeeId} deviceId={deviceId} teamId={teamId} path={path} onClose={onClose} embedded />}
    </div>;
  const picker = view !== 'changes' && employeeId && <div className="px-4 py-4 sm:px-6">
      <ProjectDirectoryPicker key={JSON.stringify([employeeId, deviceId, teamId])} employeeId={employeeId} deviceId={deviceId} teamId={teamId} value={path} projects={projects}
        supported={supported} onSelect={select} onClose={back} embedded initiallyCreating={view === 'new'} />
    </div>;
  if (standalone) return <div className="h-full bg-[var(--aglit-color-surface)] text-[var(--aglit-color-text)]">
    <div className="mx-auto flex h-full max-w-6xl flex-col">
      <div className="flex shrink-0 items-center gap-2 px-4 py-3 sm:px-6" role="group" aria-label="Project context">
        <div className="min-w-0"><ProjectPickerButton path={path} label={projectLabel} disabled={!employeeId} open={projectPicker === 'select'} onClick={() => setProjectPicker('select')} /></div>
        <button type="button" className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm text-[var(--aglit-color-text)] hover:bg-[var(--aglit-color-raised)]" onClick={() => setProjectPicker('add')}><Plus size={15} aria-hidden="true" />Add project</button>
        {onAskOncall && path ? (
          <div className="ml-auto">
            <ChatWorkspaceControls employeeId={employeeId} deviceId={deviceId}
              onAskOncall={onAskOncall} askingOncall={askingOncall} />
          </div>
        ) : null}
      </div>
      <div className="flex min-h-0 flex-1 flex-col px-4 sm:px-6">
        <DialogTabs label="Project views" value={projectView} scrollPanel
          onChange={value => { if (projectViews.includes(value as typeof projectView)) setProjectView(value as typeof projectView); }}
          items={projectViews.map(label => ({ id: label, label }))}>
      {error}{review}
      {!employeeId && <p role="status" className="px-4 py-4 text-sm text-[var(--aglit-color-secondary)] sm:px-6">Connecting to your projects…</p>}
      {employeeId && !path && !preferenceError && <p role="status" className="px-4 py-4 text-sm text-[var(--aglit-color-secondary)] sm:px-6">{projectLabel ? `Opening ${projectLabel}…` : 'Select a project to see its views.'}</p>}
      {employeeId && path && projectView === 'Setup' && <DevSwarmSetup key={`setup:${employeeId}:${deviceId ?? ''}:${path}`} employeeId={employeeId} deviceId={deviceId} teamId={teamId} path={path}
        onStartProjectChat={onPrefillProjectChat} onOpenView={setProjectView} />}
      {employeeId && path && projectView === 'Setup' && ownsDevice && <ProjectRemoval key={`remove:${employeeId}:${deviceId ?? ''}:${path}`} employeeId={employeeId} deviceId={deviceId} teamId={teamId} path={path} name={projectLabel || projectName(path)} />}
      {employeeId && path && projectView === 'Pipelines' && <div className="py-4">
        {projectId ? <ManagementSettings key={JSON.stringify([employeeId, deviceId, teamId, projectId])} view="pipelines"
          pipelineProjectId={projectId} pipelineDeviceId={deviceId} />
          : <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">Connecting to this project…</p>}
      </div>}
      {employeeId && path && projectView === 'Wiki' && <ProjectWiki key={`${employeeId}:${deviceId ?? ''}:${path}`} employeeId={employeeId} deviceId={deviceId} teamId={teamId} path={path} />}
      {employeeId && path && projectView === 'Dashboard' && (projectId
        ? <ProjectDashboard key={JSON.stringify([employeeId, deviceId, teamId, projectId])} employeeId={employeeId} deviceId={deviceId} teamId={teamId} projectId={projectId} />
        : <p role="status" className="py-4 text-sm text-[var(--aglit-color-secondary)]">Choose a registered project to open its dashboards.</p>)}
      {employeeId && projectId && projectView === 'Incidents' && <ProjectIncidents key={`${employeeId}:${deviceId ?? ''}:${projectId}`}
        employeeId={employeeId} deviceId={deviceId} projectId={projectId} />}
        </DialogTabs>
      </div>
      {projectPicker === 'select' && employeeId && <ProjectDirectoryPicker key={JSON.stringify([employeeId, deviceId, teamId])} employeeId={employeeId} deviceId={deviceId} teamId={teamId} value={path} projects={projects}
        supported={supported} onSelect={select} onAddProject={() => setProjectPicker('add')} onClose={() => setProjectPicker(null)} />}
      {projectPicker === 'add' && <Dialog isOpen onClose={() => setProjectPicker(null)} title="Add project" description="Choose a computer and the folder to sync as a project." maxWidth="lg">
        {employeeSelector && <div className="aglit-new-chat-employee-selector mb-4 w-44 max-w-full">{employeeSelector}</div>}
        {employeeId ? <ProjectDirectoryPicker key={JSON.stringify([employeeId, deviceId, teamId])} employeeId={employeeId} deviceId={deviceId} teamId={teamId} value={null} projects={[]}
          supported={supported} onSelect={select} onClose={() => setProjectPicker(null)} embedded initiallyCreating />
          : <p role="status" className="text-sm text-[var(--aglit-color-secondary)]">Select a computer to browse its folders.</p>}
      </Dialog>}
    </div>
  </div>;
  return <Dialog isOpen onClose={view === 'changes' || !path && view === 'projects' ? onClose : back}
    title={view === 'new' ? 'Add project' : view === 'projects' ? 'Switch project' : 'Projects'}
    showHeaderIcon={false} maxWidth="3xl" contentClassName="p-0" headerContent={header}>{error}{review}{picker}</Dialog>;
}
