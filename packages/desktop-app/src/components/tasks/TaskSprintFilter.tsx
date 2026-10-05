import type { TaskFilterPreference } from '../../stores/taskFilterPreference';

type Props = {
  filter: TaskFilterPreference;
  currentCycleStartDate: string;
  availableCycleStartDates: string[];
  onChange: (update: Partial<TaskFilterPreference>) => void;
  subject?: 'tasks' | 'chats';
};

export function TaskSprintFilter({
  filter,
  currentCycleStartDate,
  availableCycleStartDates,
  onChange,
  subject = 'tasks',
}: Props) {
  const dates = [...new Set([...availableCycleStartDates, filter.cycleStartDate])]
    .filter(
      date =>
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        (date !== currentCycleStartDate || date === filter.cycleStartDate)
    )
    .sort()
    .reverse();
  return (
    <>
      <label className="flex items-center gap-2 text-sm font-medium text-neutral-700">
        Sprint
        <select
          aria-label={`Filter ${subject} by cycle`}
          value={filter.cycleStartDate}
          onChange={event => onChange({ cycleStartDate: event.target.value })}
          className="h-9 rounded-lg border border-neutral-200 bg-white px-2 text-sm text-neutral-900"
        >
          <option value="current">Current week</option>
          <option value="all">All sprints</option>
          <option value="backlog">Backlog</option>
          {dates.map(date => (
            <option key={date} value={date}>
              Week of {date}
            </option>
          ))}
        </select>
      </label>
      {filter.cycleStartDate !== 'all' && filter.cycleStartDate !== 'backlog' ? (
        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-neutral-700">
          <input
            type="checkbox"
            checked={filter.includeCycleless}
            onChange={event => onChange({ includeCycleless: event.target.checked })}
            className="h-4 w-4 rounded border-neutral-300 accent-neutral-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950"
          />
          Show {subject} without a cycle
        </label>
      ) : null}
    </>
  );
}
