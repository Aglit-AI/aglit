import type { SharedProject } from './useNewChatProjectDirectory';
import { useProjectEmployeeIdentity } from './useProjectEmployeeIdentity';
import { preserveEditableFocus } from '../../../utils/preserveEditableFocus';
import { type ReactNode, type Ref, useEffect, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, FolderOpen } from 'lucide-react';
import { p1_systemTools } from '../../../generated/tool-client';
import { ProjectDirectoryPicker } from './ProjectDirectoryPicker';
import { projectName } from './projectDirectory';

type Props = {
  employeeSelector?: ReactNode;
  deviceSelector?: ReactNode;
  deviceSelectorHostRef?: Ref<HTMLDivElement>;
  employeeId: string;
  deviceId?: string;
  teamId?: string;
  teamName?: string;
  value: string | null;
  projectLabel?: string;
  projects?: string[];
  catalog?: SharedProject[];
  preferenceError?: string;
  disabled: boolean;
  onSelect: (path: string, project?: SharedProject) => void;
  onOpenChange: (open: boolean) => void;
};
const chip = 'inline-flex h-10 min-h-10 min-w-0 max-w-full items-center gap-1.5 rounded-xl border border-[var(--aglit-new-chat-hairline)] bg-[var(--aglit-new-chat-surface)] px-3 text-left font-[inherit] text-[var(--aglit-new-chat-ink)] shadow-[var(--aglit-new-chat-raised-shadow)] transition-colors hover:bg-[var(--aglit-color-raised)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--aglit-new-chat-hairline-strong)]';

export function ProjectPickerButton({ path, label, disabled, open, onClick, problem }: {
  path: string | null;
  label?: string;
  disabled?: boolean;
  open: boolean;
  onClick(): void;
  /** Why the shown project is not open yet; visible on the chip, not only inside the picker. */
  problem?: string;
}) {
  const warning = !path && problem ? problem : undefined;
  return <button type="button" disabled={disabled} onClick={onClick} className={chip} title={warning ?? path ?? 'Choose a project'} aria-label={path ? 'Switch project' : 'Choose a project'} aria-description={warning} aria-haspopup="dialog" aria-expanded={open}>
    {warning ? <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[var(--aglit-color-danger)]" aria-hidden="true" />
      : <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
    <span className="flex min-w-0 flex-col">
      <span className={`text-[10px] font-medium leading-3 ${warning ? 'text-[var(--aglit-color-danger)]' : 'text-neutral-500'}`}>{warning ? 'Project unavailable' : 'Project'}</span>
      <span className="max-w-[220px] truncate text-xs font-medium leading-4">{label || (path ? projectName(path) : 'Select project')}</span>
    </span>
    <ChevronDown className="h-3 w-3 shrink-0 text-neutral-500" aria-hidden="true" />
  </button>;
}

export function NewChatProjectCard({ employeeSelector, deviceSelector, deviceSelectorHostRef, employeeId: requestedEmployeeId, deviceId, teamId, value, projectLabel, catalog, projects = [], preferenceError, disabled, onSelect, onOpenChange }: Props) {
  const drag = useRef<{ pointerId: number; x: number; scrollLeft: number; moved: boolean } | null>(null);
  const employeeId = useProjectEmployeeIdentity(requestedEmployeeId);
  // null while the computer is being asked: "no folder browsing" is only said once it answered.
  const target = JSON.stringify([employeeId, deviceId]);
  const [support, setSupport] = useState<{target: string; available: boolean} | null>(null);
  const available = support?.target === target ? support.available : null;
  const [isOpen, setIsOpen] = useState(false);
  // A busy or reconnecting computer can miss the first check; opening the picker asks again.
  const pickerKey = JSON.stringify([employeeId, deviceId, teamId]);
  const cached = useRef<{ key: string; projects: SharedProject[]; catalog?: SharedProject[] } | null>(null);
  const initialProjects = cached.current?.key === pickerKey && cached.current.catalog === catalog
    ? cached.current.projects : catalog;
  useEffect(() => {
    let current = true;
    const publish = (supported: boolean) => {
      if (!current) return;
      setSupport({target, available: supported});
    };
    // Only retain a confirmed answer from this employee on this computer.
    setSupport(previous => previous?.target === target && previous.available ? previous : null);
    if (!isOpen || !employeeId || (support?.target === target && support.available)) return () => { current = false; };
    {
      void p1_systemTools.system({ action: 'view_action_input_schema', tool_name: 'p1_file' },
        'Check project folder support from Console', { employeeId, deviceId, userInitiated: true, source: 'user', userHidden: true, persistExecution: false }
      ).then(result => {
        const data = result.data;
        publish(result.success && !!data && 'availableActions' in data && Array.isArray(data.availableActions) && data.availableActions.includes('browse'));
      }).catch(() => publish(false));
    }
    return () => { current = false; };
  }, [employeeId, deviceId, target, isOpen]);
  useEffect(() => () => onOpenChange(false), [onOpenChange]);
  const open = () => { setIsOpen(true); onOpenChange(true); };
  const close = () => { setIsOpen(false); onOpenChange(false); };
  return <div className="contents" onPointerDownCapture={preserveEditableFocus} onMouseDownCapture={preserveEditableFocus}>
    <div className="mb-2 flex max-w-full items-center gap-2 overflow-x-auto overscroll-x-contain pb-1" data-testid="chat-context-controls"
      role="region" aria-label="Chat context controls" tabIndex={0}
      onPointerDown={event => {
        drag.current = null;
        const row = event.currentTarget;
        if (event.pointerType !== 'mouse' || event.button !== 0 || row.scrollWidth <= row.clientWidth) return;
        drag.current = { pointerId: event.pointerId, x: event.clientX, scrollLeft: row.scrollLeft, moved: false };
      }}
      onPointerMove={event => {
        const active = drag.current;
        if (!active || active.pointerId !== event.pointerId || !event.buttons) return;
        const delta = event.clientX - active.x;
        if (!active.moved && Math.abs(delta) < 6) return;
        active.moved = true;
        event.preventDefault();
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.scrollLeft = active.scrollLeft - delta;
      }}
      onPointerUp={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => { drag.current = null; }}
      onClickCapture={event => {
        if (!drag.current?.moved || event.detail === 0) return;
        drag.current = null;
        event.preventDefault(); event.stopPropagation();
      }}>
      {employeeSelector ? <div className="aglit-new-chat-employee-selector w-44 shrink-0" data-testid="chat-employee-selector-slot">{employeeSelector}</div> : null}
      <div ref={deviceSelectorHostRef} className="shrink-0 empty:hidden" data-testid="chat-device-selector-slot">{deviceSelector}</div>
      <div className="flex shrink-0 items-center gap-2">
      {/* A catalog error belongs in the picker. Only a named project can fail to open. */}
      <ProjectPickerButton path={value} label={projectLabel} problem={projectLabel?.trim() ? preferenceError : undefined} disabled={disabled || !employeeId} open={isOpen} onClick={open} />
      </div>
    </div>
    {isOpen && employeeId && <ProjectDirectoryPicker key={pickerKey} initialProjects={initialProjects}
      onProjectsLoaded={projects => { cached.current = { key: pickerKey, projects, catalog }; }} employeeId={employeeId} deviceId={deviceId} teamId={teamId} value={value} projects={projects} preferenceError={preferenceError} supported={available} onSelect={onSelect} onClose={close} />}
  </div>;
}
