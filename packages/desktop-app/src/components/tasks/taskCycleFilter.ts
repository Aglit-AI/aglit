import { taskCycleSelections, type TaskFilterPreference } from '../../stores/taskFilterPreference';

// Planning and worked cycles are independent of creation/run timestamps.
export function matchesTaskCycle(
  task: { cycleStartDate?: unknown; workedCycleStartDates?: unknown },
  filter: TaskFilterPreference,
  currentCycleStartDate: string
): boolean {
  const plannedCycle = typeof task.cycleStartDate === 'string' ? task.cycleStartDate.trim() : '';
  return taskCycleSelections(filter).some(selection => {
    if (selection === 'all') return true;
    if (selection === 'backlog') return !plannedCycle;
    const selected = selection === 'current' ? currentCycleStartDate : selection;
    return (
      plannedCycle === selected ||
      (Array.isArray(task.workedCycleStartDates) && task.workedCycleStartDates.includes(selected))
    );
  });
}
