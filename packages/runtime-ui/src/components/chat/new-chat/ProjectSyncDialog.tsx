import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronDown, Folder, GitBranch, Plus } from 'lucide-react';
import { Dialog } from '../../Dialog';
import { MiddleEllipsis } from '../../ui/MiddleEllipsis';
import { DevSwarmReview } from './DevSwarmReview';
import { ProjectDirectoryPicker } from './ProjectDirectoryPicker';
import { projectName } from './projectDirectory';

type Props = {
  employeeId: string;
  deviceId?: string;
  teamId?: string;
  path: string | null;
  projectLabel?: string;
  projects?: string[];
  preferenceError?: string;
  supported?: boolean;
  standalone?: boolean;
  onSelect(path: string): void;
  onClose(): void;
};

const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-neutral-200 px-3 py-2 text-sm text-neutral-900 hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';

export function ProjectSyncDialog({ employeeId, deviceId, teamId, path, projectLabel, projects = [], preferenceError, supported = true, standalone = false, onSelect, onClose }: Props) {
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
  const select = (next: string) => { onSelect(next); setView('changes'); };

  const header = <div className="border-b border-neutral-200 px-4 py-3 sm:pr-12">
      <div className="flex flex-wrap items-center gap-2">
        {view !== 'changes' && path && <button type="button" onClick={back} className={button} aria-label="Back to changes"><ArrowLeft size={16} /></button>}
        <button type="button" onClick={() => setView(view === 'projects' && path ? 'changes' : 'projects')}
          aria-label="Switch project" aria-expanded={view === 'projects'} className={`${button} min-w-0 flex-1 justify-start`}>
          <Folder size={16} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left font-semibold">{path ? projectLabel || projectName(path) : 'Choose project'}</span>
          <ChevronDown size={14} className="shrink-0" />
        </button>
        <button type="button" onClick={() => { if (view !== 'new') setPreviousView(view); setView('new'); }} className={button}><Plus size={16} />Add project</button>
      </div>
      {path && <MiddleEllipsis text={path} className="mt-2 block text-xs text-neutral-500" />}
    </div>;
  const content = <>
    {preferenceError && <p role="alert" className="px-4 pt-3 text-sm text-red-700">{preferenceError}</p>}
    {path && <div hidden={view !== 'changes'} className="px-4 py-4 sm:px-6">
      <DevSwarmReview key={`${employeeId}:${deviceId ?? ''}:${path}`} employeeId={employeeId} deviceId={deviceId} teamId={teamId} path={path} onClose={onClose} embedded collapseLocalChanges={standalone} />
    </div>}
    {view !== 'changes' && <div className="px-4 py-4 sm:px-6">
      <ProjectDirectoryPicker employeeId={employeeId} teamId={teamId} value={path} projects={projects}
        supported={supported} onSelect={select} onClose={back} embedded initiallyCreating={view === 'new'} />
    </div>}
  </>;
  if (standalone) return <div className="h-full overflow-y-auto bg-white text-neutral-950">
    <div className="mx-auto max-w-5xl">
      <div className="flex items-center gap-3 px-4 pt-4 sm:px-6">
        <h1 className="flex items-center gap-2 text-lg font-semibold"><GitBranch size={18} aria-hidden="true" /> Code</h1>
      </div>
      {header}
      {content}
    </div>
  </div>;
  return <Dialog isOpen onClose={view === 'changes' || !path && view === 'projects' ? onClose : back}
    title={view === 'new' ? 'Add project' : view === 'projects' ? 'Switch project' : 'Projects'}
    showHeaderIcon={false} maxWidth="3xl" contentClassName="p-0" headerContent={header}>{content}</Dialog>;
}
