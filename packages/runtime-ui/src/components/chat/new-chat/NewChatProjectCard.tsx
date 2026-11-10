import { useProjectEmployeeIdentity } from './useProjectEmployeeIdentity';
import { preserveEditableFocus } from '../../../utils/preserveEditableFocus';
import { type Ref, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Cloud, Folder } from 'lucide-react';
import { p1_systemTools } from '../../../generated/tool-client';
import { ProjectDirectoryPicker } from './ProjectDirectoryPicker';
import { ProjectSyncDialog } from './ProjectSyncDialog';
import { projectName } from './projectDirectory';

type Props = {
  deviceSelectorHostRef?: Ref<HTMLDivElement>;
  employeeId: string;
  teamId?: string;
  teamName?: string;
  value: string | null;
  projectLabel?: string;
  projects?: string[];
  preferenceError?: string;
  disabled: boolean;
  onSelect: (path: string) => void;
  onOpenChange: (open: boolean) => void;
  onAvailabilityChange?: (available: boolean) => void;
};
const chip = 'inline-flex h-10 min-w-0 max-w-full items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-3 text-left text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500';

export function NewChatProjectCard({ deviceSelectorHostRef, employeeId: requestedEmployeeId, teamId, teamName, value, projectLabel, projects = [], preferenceError, disabled, onSelect, onOpenChange, onAvailabilityChange }: Props) {
  const employeeId = useProjectEmployeeIdentity(requestedEmployeeId);
  const [available, setAvailable] = useState(false);
  const [mode, setMode] = useState<'project' | 'sync' | null>(null);
  const [synced, setSynced] = useState({ path: '', enabled: false });
  const report = useRef(onAvailabilityChange);
  useEffect(() => {
    let current = true;
    const publish = (supported: boolean) => {
      if (!current) return;
      setAvailable(supported); report.current?.(supported);
    };
    publish(false);
    if (!employeeId) return () => { current = false; };
    {
      void p1_systemTools.system({ action: 'view_action_input_schema', tool_name: 'p1_file' },
        'UI: Check project folder support', { employeeId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false }
      ).then(result => {
        const data = result.data;
        publish(result.success && !!data && 'availableActions' in data && Array.isArray(data.availableActions) && data.availableActions.includes('browse'));
      }).catch(() => publish(false));
    }
    return () => { current = false; };
  }, [employeeId]);
  useEffect(() => () => onOpenChange(false), [onOpenChange]);
  const open = (next: 'project' | 'sync') => { setMode(next); onOpenChange(true); };
  const close = () => { setMode(null); onOpenChange(false); };
  return <div className="contents" onPointerDownCapture={preserveEditableFocus} onMouseDownCapture={preserveEditableFocus}>
    <div className="mb-2 flex max-w-full items-end gap-2" data-testid="chat-context-controls">
      <div ref={deviceSelectorHostRef} className="min-w-0 max-w-[45%] empty:hidden" data-testid="chat-device-selector-slot" />
      <div className="flex min-w-0 items-center gap-2">
      <button type="button" disabled={disabled || !employeeId} onClick={() => open('project')} className={chip} title={value ?? 'Choose a project folder'} aria-label="Select project folder" aria-haspopup="dialog" aria-expanded={mode === 'project'}>
        <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="flex min-w-0 flex-col">
          <span className="text-[10px] font-medium leading-3 text-neutral-500">Project</span>
          <span className="max-w-[220px] truncate text-xs font-medium leading-4">{value ? projectLabel || projectName(value) : 'Select project'}</span>
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 text-neutral-500" aria-hidden="true" />
      </button>
      {value && <button type="button" className={chip} disabled={disabled || !employeeId} onClick={() => open('sync')} aria-label="Dev Swarm Review" aria-haspopup="dialog" aria-expanded={mode === 'sync'}>
        {synced.path === value && synced.enabled ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Cloud className="h-3.5 w-3.5" aria-hidden="true" />}
        <span className="text-xs font-medium">Dev Swarm Review</span>
      </button>}
      </div>
    </div>
    {mode === 'project' && employeeId && <ProjectDirectoryPicker employeeId={employeeId} teamId={teamId} value={value} projects={projects} preferenceError={preferenceError} supported={available} onSelect={onSelect} onClose={close} />}
    {mode === 'sync' && employeeId && value && <ProjectSyncDialog employeeId={employeeId} teamId={teamId} teamName={teamName} path={value} onClose={close} onSaved={enabled => setSynced({ path: value, enabled })} />}
  </div>;
}
