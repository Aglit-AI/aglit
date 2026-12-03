import { useRef } from 'react';
import { HorizontalScrollbar } from '../shared/HorizontalScrollbar';
import type { TaskStatusBucket } from './taskStatus';
import { DEFAULT_TASK_RANGE_DAYS } from '../../stores/taskFilterPreference';

type Props = {
  open: boolean;
  columns: readonly TaskStatusBucket[];
  columnOptions: readonly { id: TaskStatusBucket; label: string }[];
  from: string;
  to: string;
  rangeIsDefault: boolean;
  participants: 'mine' | 'all';
  teamId: string;
  tag: string;
  employeeId: string;
  model: string;
  employees: readonly { id: string; name: string }[];
  models: readonly string[];
  teams: readonly { id: string; name: string }[];
  tags: readonly string[];
  onColumnsChange: (columns: TaskStatusBucket[] | undefined) => void;
  onRangeChange: (range: { from: string; to: string } | undefined) => void;
  onParticipantsChange: (participants: 'mine' | 'all') => void;
  onTeamChange: (team: string) => void;
  onTagChange: (tag: string) => void;
  onEmployeeChange: (employeeId: string) => void;
  onModelChange: (model: string) => void;
  onClose: () => void;
};

const fieldClass = 'grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] items-center gap-2 text-sm font-medium text-neutral-700';
const selectClass = 'h-9 w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-900';
const dateClass = 'h-9 min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-900';

export function TaskFilterPanel(props: Props) {
  const columnsViewport = useRef<HTMLDivElement>(null);
  const selected = new Set(props.columns);
  const toggle = (id: TaskStatusBucket) => {
    const next = props.columnOptions.map(option => option.id)
      .filter(column => column === id ? !selected.has(column) : selected.has(column));
    // Every column selected is the same as no column filter; never leave the board empty.
    if (next.length === 0) return;
    props.onColumnsChange(next.length === props.columnOptions.length ? undefined : next);
  };
  return (
    <div
      className={`${props.open ? 'flex' : 'hidden'} order-last w-full min-w-0 max-h-[70vh] flex-col items-stretch gap-3 overflow-y-auto rounded-lg border border-neutral-200 bg-white p-3 shadow-lg lg:absolute lg:left-0 lg:top-full lg:z-30 lg:mt-2 lg:w-[28rem]`}
      aria-label="Task filters"
      id="task-filters"
      onKeyDown={event => { if (event.key === 'Escape') props.onClose(); }}
    >
      <fieldset className="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] items-start gap-2">
        <legend className="sr-only">Columns to show</legend>
        <span aria-hidden="true" className="pt-1.5 text-sm font-medium text-neutral-700">Columns</span>
        <div className="min-w-0 [&>.aglit-horizontal-scrollbar:disabled]:hidden [&:is(:hover,:focus-within)>.aglit-horizontal-scrollbar:not(:disabled)]:opacity-100">
          <div ref={columnsViewport} className="overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <div className="flex w-max items-center gap-1.5 p-0.5">
              {props.columnOptions.map(option => (
                <button key={option.id} type="button" role="checkbox" aria-checked={selected.has(option.id)}
                  onClick={() => toggle(option.id)}
                  className={`min-h-9 shrink-0 whitespace-nowrap rounded-full border px-3 text-sm ${selected.has(option.id)
                    ? 'border-neutral-950 bg-neutral-950 text-white'
                    : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'}`}>
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <HorizontalScrollbar target={columnsViewport} label="Scroll column toggles" />
        </div>
      </fieldset>
      <fieldset className="grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] items-start gap-2">
        <legend className="sr-only">Worked between</legend>
        <span aria-hidden="true" className="pt-1.5 text-sm font-medium text-neutral-700">Worked</span>
        <div className="min-w-0 space-y-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <input type="date" aria-label="Worked from" value={props.from} max={props.to} className={dateClass}
              onChange={event => event.target.value && props.onRangeChange({ from: event.target.value, to: props.to })} />
            <span className="text-sm text-neutral-500">to</span>
            <input type="date" aria-label="Worked to" value={props.to} min={props.from} className={dateClass}
              onChange={event => event.target.value && props.onRangeChange({ from: props.from, to: event.target.value })} />
          </div>
          {props.rangeIsDefault
            ? <p className="text-xs text-neutral-500">Past {DEFAULT_TASK_RANGE_DAYS} days</p>
            : <button type="button" className="text-xs font-medium text-neutral-700 underline" onClick={() => props.onRangeChange(undefined)}>
              Back to past {DEFAULT_TASK_RANGE_DAYS} days
            </button>}
        </div>
      </fieldset>
      <label className={fieldClass}>
        Participants
        <select aria-label="Filter tasks by participant" value={props.participants} className={selectClass}
          onChange={event => props.onParticipantsChange(event.target.value as 'mine' | 'all')}>
          <option value="mine">My tasks</option>
          <option value="all">All</option>
        </select>
      </label>
      <label className={fieldClass}>
        Teams
        <select aria-label="Filter tasks by team" value={props.teamId} className={selectClass}
          onChange={event => props.onTeamChange(event.target.value)}>
          <option value="all">All teams</option>
          <option value="personal">Personal</option>
          {props.teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
        </select>
      </label>
      <label className={fieldClass}>
        Employee
        <select aria-label="Filter tasks by employee" value={props.employeeId} className={selectClass}
          onChange={event => props.onEmployeeChange(event.target.value)}>
          <option value="">All employees</option>
          {props.employees.map(employee => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
        </select>
      </label>
      <label className={fieldClass}>
        Tag
        <input aria-label="Filter tasks by tag" type="search" placeholder="All tags" list="task-filter-tags"
          value={props.tag} className={selectClass} onChange={event => props.onTagChange(event.target.value)} />
        <datalist id="task-filter-tags">
          {props.tags.map(tag => <option key={tag} value={tag} />)}
        </datalist>
      </label>
      <label className={fieldClass}>
        Model
        <input aria-label="Filter tasks by model" type="search" placeholder="All models" list="task-filter-models"
          value={props.model} className={selectClass} onChange={event => props.onModelChange(event.target.value)} />
        <datalist id="task-filter-models">
          {props.models.map(model => <option key={model} value={model} />)}
        </datalist>
      </label>
      <button type="button" className="rounded-lg border border-neutral-200 px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
        onClick={() => {
          props.onTeamChange('all');
          props.onTagChange('');
          props.onEmployeeChange('');
          props.onModelChange('');
          props.onParticipantsChange('all');
          props.onColumnsChange(undefined);
          props.onRangeChange(undefined);
        }}>
        Clear filters
      </button>
    </div>
  );
}
