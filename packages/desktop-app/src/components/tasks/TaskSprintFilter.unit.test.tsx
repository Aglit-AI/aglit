import { fireEvent, render, screen } from '@testing-library/react';

import {
  DEFAULT_TASK_FILTER,
  readTaskFilterPreferences,
  taskFilterScopeKey,
} from '../../stores/taskFilterPreference';
import { useTasksSurfaceStore } from '../../stores/tasksSurfaceStore';
import { TaskSprintFilter } from './TaskSprintFilter';
import { matchesTaskCycle } from './taskCycleFilter';
import { planningCycleDate } from './taskTimelineDate';

const scope = taskFilterScopeKey('first@example.com', 'workspace')!;
const tasks = [
  { id: 'planned', cycleStartDate: '2026-09-28', createdAt: '2025-01-01' },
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
  const setFilter = useTasksSurfaceStore(state => state.setCycleFilter);
  const view = useTasksSurfaceStore(state => state.view);
  const filtered = tasks.filter(task => matchesTaskCycle(task, filter, planningCycleDate(now)));
  return (
    <>
      <TaskSprintFilter
        filter={filter}
        currentCycleStartDate={planningCycleDate(now)}
        availableCycleStartDates={['2026-09-21', '2026-09-28', '2026-10-05']}
        onChange={update => setFilter(scopeKey, update)}
      />
      <output data-testid="tasks">{filtered.map(task => task.id).join(',')}</output>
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

it('defaults to the local current Monday and includes checked cycleless tasks regardless of creation date', () => {
  render(<Harness />);
  expect(screen.getByLabelText('Filter tasks by cycle')).toHaveValue('current');
  expect(screen.getByLabelText('Show tasks without a cycle')).toBeChecked();
  expect(screen.getByTestId('tasks')).toHaveTextContent('planned,worked,backlog');
  fireEvent.click(screen.getByLabelText('Show tasks without a cycle'));
  expect(screen.getByTestId('tasks')).toHaveTextContent('planned,worked');
  expect(screen.getByTestId('tasks')).not.toHaveTextContent('backlog');
});

it('preserves a past sprint and unchecked inclusion across all views, remount and storage hydration', () => {
  const mounted = render(<Harness />);
  fireEvent.change(screen.getByLabelText('Filter tasks by cycle'), {
    target: { value: '2026-09-21' },
  });
  fireEvent.click(screen.getByLabelText('Show tasks without a cycle'));
  for (const view of ['list', 'board', 'timeline']) {
    fireEvent.click(screen.getByRole('button', { name: view }));
    expect(screen.getByTestId('view')).toHaveTextContent(view);
    expect(screen.getByTestId('tasks')).toHaveTextContent('worked,past');
    expect(screen.getByTestId('tasks')).not.toHaveTextContent('backlog');
  }
  mounted.unmount();
  useTasksSurfaceStore.setState({ filtersByScope: readTaskFilterPreferences() });
  render(<Harness />);
  expect(screen.getByLabelText('Filter tasks by cycle')).toHaveValue('2026-09-21');
  expect(screen.getByLabelText('Show tasks without a cycle')).not.toBeChecked();
});

it('keeps choices isolated between users and workspaces and restores them on return', () => {
  const mounted = render(<Harness />);
  fireEvent.change(screen.getByLabelText('Filter tasks by cycle'), { target: { value: 'all' } });
  for (const otherScope of [
    taskFilterScopeKey('second@example.com', 'workspace')!,
    taskFilterScopeKey('first@example.com', 'other')!,
  ]) {
    mounted.rerender(<Harness scopeKey={otherScope} />);
    expect(screen.getByLabelText('Filter tasks by cycle')).toHaveValue('current');
  }
  mounted.rerender(<Harness />);
  expect(screen.getByLabelText('Filter tasks by cycle')).toHaveValue('all');
  expect(screen.getByTestId('tasks')).toHaveTextContent('planned,worked,backlog,past,future');
});

it('rolls Current week forward at Monday while an explicit past date remains fixed', () => {
  const mounted = render(<Harness now={new Date(2026, 9, 4, 23, 59)} />);
  expect(screen.getByTestId('tasks')).toHaveTextContent('planned,worked,backlog');
  mounted.rerender(<Harness now={new Date(2026, 9, 5, 0, 1)} />);
  expect(screen.getByTestId('tasks')).toHaveTextContent('backlog,future');
  fireEvent.change(screen.getByLabelText('Filter tasks by cycle'), {
    target: { value: '2026-09-21' },
  });
  mounted.rerender(<Harness now={new Date(2026, 9, 12)} />);
  expect(screen.getByTestId('tasks')).toHaveTextContent('worked,backlog,past');
});

it('keeps Backlog based on absent planning membership and ignores cycleless toggle there', () => {
  expect(
    tasks
      .filter(task =>
        matchesTaskCycle(task, { cycleStartDate: 'backlog', includeCycleless: false }, '2026-09-28')
      )
      .map(task => task.id)
  ).toEqual(['backlog']);
});

it('keeps selected historical dates available even when that cycle has no loaded tasks', () => {
  useTasksSurfaceStore.getState().setCycleFilter(scope, { cycleStartDate: '2026-08-03' });
  render(<Harness />);
  expect(screen.getByRole('option', { name: 'Week of 2026-08-03' })).toBeInTheDocument();
  expect(screen.getByLabelText('Filter tasks by cycle')).toHaveValue('2026-08-03');
});

it('recovers malformed storage and refuses invalid or unauthenticated choices', () => {
  window.sessionStorage.setItem('aglit:tasks:sprint-filter:v1', '{');
  expect(readTaskFilterPreferences()).toEqual({});
  const setFilter = useTasksSurfaceStore.getState().setCycleFilter;
  setFilter(null, { cycleStartDate: 'all' });
  setFilter(scope, { cycleStartDate: '2026-09-29' });
  setFilter(scope, { cycleStartDate: '2026-02-30' });
  expect(useTasksSurfaceStore.getState().filtersByScope).toEqual({});
  expect(taskFilterScopeKey(undefined, 'workspace')).toBeNull();
});
