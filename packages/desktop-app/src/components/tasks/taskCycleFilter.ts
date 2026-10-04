import type { TaskFilterPreference } from '../../stores/taskFilterPreference';

// Planning and worked cycles are independent of creation/run timestamps.
export function matchesTaskCycle(
  task: { cycleStartDate?: unknown; workedCycleStartDates?: unknown },
  filter: TaskFilterPreference,
  currentCycleStartDate: string
): boolean {
  const plannedCycle = typeof task.cycleStartDate === 'string' ? task.cycleStartDate.trim() : '';
  if (filter.cycleStartDate === 'all') return true;
  if (filter.cycleStartDate === 'backlog') return !plannedCycle;
  const selected =
    filter.cycleStartDate === 'current' ? currentCycleStartDate : filter.cycleStartDate;
  return (
    (!plannedCycle && filter.includeCycleless) ||
    plannedCycle === selected ||
    (Array.isArray(task.workedCycleStartDates) && task.workedCycleStartDates.includes(selected))
  );
}
