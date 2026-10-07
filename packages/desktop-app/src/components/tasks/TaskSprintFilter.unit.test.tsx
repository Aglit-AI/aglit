import { fireEvent, render, screen } from '@testing-library/react';

import {
  DEFAULT_TASK_FILTER,
  readTaskFilterPreferences,
  taskCycleSelections,
  taskFilterScopeKey,
} from '../../stores/taskFilterPreference';
import { useTasksSurfaceStore } from '../../stores/tasksSurfaceStore';
import { TaskSprintFilter } from './TaskSprintFilter';
import { matchesTaskCycle } from './taskCycleFilter';
import { planningCycleDate } from './taskTimelineDate';

const scope = taskFilterScopeKey('first@example.com', 'workspace')!;
const tasks = [
  { id: 'planned', cycleStartDate: '2026-09-28' },
  { id: 'worked', cycleStartDate: '2026-09-21', workedCycleStartDates: ['2026-09-28'] },
  { id: 'backlog' },
  { id: 'past', cycleStartDate: '2026-09-21' },
  { id: 'future', cycleStartDate: '2026-10-05' },
];
function Harness({
  scopeKey = scope,
  now = new Date(2026, 9, 2),
}: {
  scopeKey?: string;
  now?: Date;
}) {
  const filter = useTasksSurfaceStore(
    state => state.filtersByScope[scopeKey] ?? DEFAULT_TASK_FILTER
  );
  const view = useTasksSurfaceStore(state => state.view);
  return (
    <>
      <TaskSprintFilter
        filter={filter}
        currentCycleStartDate={planningCycleDate(now)}
        availableCycleStartDates={['2026-09-21', '2026-09-28', '2026-10-05']}
        onChange={update => useTasksSurfaceStore.getState().setCycleFilter(scopeKey, update)}
      />
      <output data-testid="tasks">
        {tasks
          .filter(task => matchesTaskCycle(task, filter, planningCycleDate(now)))
          .map(task => task.id)
          .join(',')}
      </output>
      <output data-testid="view">{view}</output>
      {(['list', 'board', 'timeline'] as const).map(next => (
        <button key={next} onClick={() => useTasksSurfaceStore.getState().setView(next)}>
          {next}
        </button>
      ))}
    </>
  );
}
beforeEach(() => {
  window.sessionStorage.clear();
  useTasksSurfaceStore.setState({ filtersByScope: {}, view: 'board' });
});
const openMenu = () => fireEvent.click(screen.getByText(/^Sprint:/));
it('defaults to current week plus unsprinted in one multiselect without the old checkbox', () => {
  render(<Harness />);
  openMenu();
  expect(screen.getByLabelText('Current week')).toBeChecked();
  expect(screen.getByLabelText('Tasks without a sprint')).toBeChecked();
  expect(screen.queryByLabelText('Show tasks without a cycle')).toBeNull();
  fireEvent.click(screen.getByLabelText('Tasks without a sprint'));
  expect(screen.getByTestId('tasks').textContent).toBe('planned,worked');
});
it('unions multiple sprints across all views and storage hydration', () => {
  const mounted = render(<Harness />);
  openMenu();
  fireEvent.click(screen.getByLabelText('Week of 2026-10-05'));
  fireEvent.click(screen.getByLabelText('Tasks without a sprint'));
  for (const view of ['list', 'board', 'timeline']) {
    fireEvent.click(screen.getByRole('button', { name: view }));
    expect(screen.getByTestId('tasks').textContent).toBe('planned,worked,future');
  }
  mounted.unmount();
  useTasksSurfaceStore.setState({ filtersByScope: readTaskFilterPreferences() });
  render(<Harness />);
  openMenu();
  expect(screen.getByLabelText('Current week')).toBeChecked();
  expect(screen.getByLabelText('Week of 2026-10-05')).toBeChecked();
  expect(screen.getByLabelText('Tasks without a sprint')).not.toBeChecked();
});
it('isolates choices between authenticated users and devices', () => {
  const mounted = render(<Harness />);
  openMenu();
  fireEvent.click(screen.getByLabelText('All sprints'));
  for (const scopeKey of [
    taskFilterScopeKey('second@example.com', 'workspace')!,
    taskFilterScopeKey('first@example.com', 'other')!,
  ]) {
    mounted.rerender(<Harness scopeKey={scopeKey} />);
    expect(screen.getByLabelText('Current week')).toBeChecked();
    expect(screen.getByLabelText('All sprints')).not.toBeChecked();
  }
  mounted.rerender(<Harness />);
  expect(screen.getByLabelText('All sprints')).toBeChecked();
  expect(screen.getByTestId('tasks').textContent).toBe('planned,worked,backlog,past,future');
});
it('rolls current week at local Monday and keeps explicit past dates fixed', () => {
  const mounted = render(<Harness now={new Date(2026, 9, 4, 23, 59)} />);
  openMenu();
  expect(screen.getByTestId('tasks').textContent).toBe('planned,worked,backlog');
  mounted.rerender(<Harness now={new Date(2026, 9, 5, 0, 1)} />);
  expect(screen.getByTestId('tasks').textContent).toBe('backlog,future');
  fireEvent.click(screen.getByLabelText('Week of 2026-09-21'));
  fireEvent.click(screen.getByLabelText('Current week'));
  mounted.rerender(<Harness now={new Date(2026, 9, 12)} />);
  expect(screen.getByTestId('tasks').textContent).toBe('worked,backlog,past');
});
it('supports unsprinted alone and a saved empty selection', () => {
  render(<Harness />);
  openMenu();
  fireEvent.click(screen.getByLabelText('Current week'));
  expect(screen.getByTestId('tasks').textContent).toBe('backlog');
  fireEvent.click(screen.getByLabelText('Tasks without a sprint'));
  expect(screen.getByTestId('tasks').textContent).toBe('');
  expect(taskCycleSelections(readTaskFilterPreferences()[scope])).toEqual([]);
});
it('preserves legacy past sprint and explicit unsprinted exclusion', () => {
  window.sessionStorage.setItem(
    'aglit:tasks:sprint-filter:v1',
    JSON.stringify({ [scope]: { cycleStartDate: '2026-08-03', includeCycleless: false } })
  );
  useTasksSurfaceStore.setState({ filtersByScope: readTaskFilterPreferences() });
  render(<Harness />);
  openMenu();
  expect(screen.getByLabelText('Week of 2026-08-03')).toBeChecked();
  expect(screen.getByLabelText('Tasks without a sprint')).not.toBeChecked();
});
it('rejects invalid/unauthenticated choices and persists creator/Project choices', () => {
  const set = useTasksSurfaceStore.getState().setCycleFilter;
  set(null, { cycleStartDates: ['all'] });
  set(scope, { cycleStartDates: ['2026-09-29'] });
  set(scope, { cycleStartDates: ['2026-02-30'] });
  expect(useTasksSurfaceStore.getState().filtersByScope).toEqual({});
  set(scope, {
    cycleStartDates: ['current', 'backlog'],
    creatorScope: 'all',
    projectId: 'canonical-project',
  });
  expect(readTaskFilterPreferences()[scope]).toMatchObject({
    cycleStartDates: ['current', 'backlog'],
    creatorScope: 'all',
    projectId: 'canonical-project',
  });
});
it('preserves the separate Chats single-select contract', () => {
  render(
    <TaskSprintFilter
      subject="chats"
      filter={DEFAULT_TASK_FILTER}
      currentCycleStartDate="2026-09-28"
      availableCycleStartDates={[]}
      onChange={jest.fn()}
    />
  );
  expect(screen.getByLabelText('Filter chats by cycle')).toHaveValue('current');
});
