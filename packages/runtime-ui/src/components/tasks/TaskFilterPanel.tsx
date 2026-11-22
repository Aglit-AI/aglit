import type { TaskStatusScope } from '../../stores/taskFilterPreference';

type Props = {
  open: boolean;
  status: TaskStatusScope;
  participants: 'mine' | 'all';
  teamId: string;
  tag: string;
  teams: readonly { id: string; name: string }[];
  tags: readonly string[];
  onStatusChange: (status: TaskStatusScope) => void;
  onParticipantsChange: (participants: 'mine' | 'all') => void;
  onTeamChange: (team: string) => void;
  onTagChange: (tag: string) => void;
  onClose: () => void;
};

const fieldClass = 'grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] items-center gap-2 text-sm font-medium text-neutral-700';
const selectClass = 'h-9 w-full min-w-0 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-900';

export function TaskFilterPanel(props: Props) {
  return (
    <div
      className={`${props.open ? 'flex' : 'hidden'} order-last w-full min-w-0 max-h-[70vh] flex-col items-stretch gap-3 overflow-y-auto rounded-lg border border-neutral-200 bg-white p-3 shadow-lg lg:absolute lg:left-0 lg:top-full lg:z-30 lg:mt-2 lg:w-[28rem]`}
      aria-label="Task filters"
      id="task-filters"
      onKeyDown={event => { if (event.key === 'Escape') props.onClose(); }}
    >
      <label className={fieldClass}>
        Status
        <select aria-label="Filter tasks by status" value={props.status} className={selectClass}
          onChange={event => props.onStatusChange(event.target.value as TaskStatusScope)}>
          <option value="active">Active</option>
          <option value="completed">Completed</option>
          <option value="all">All statuses</option>
        </select>
      </label>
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
        Tag
        <select aria-label="Filter tasks by tag" value={props.tag} className={selectClass}
          onChange={event => props.onTagChange(event.target.value)}>
          <option value="all">All tags</option>
          {props.tags.map(tag => <option key={tag} value={tag}>{tag}</option>)}
        </select>
      </label>
      <button type="button" className="rounded-lg border border-neutral-200 px-3 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
        onClick={() => {
          props.onTeamChange('all');
          props.onTagChange('all');
          props.onParticipantsChange('all');
          props.onStatusChange('all');
        }}>
        Clear filters
      </button>
    </div>
  );
}
