import {
  readTaskFilterPreferences,
  taskFilterScopeKey,
  type TaskStatusScope,
} from './taskFilterPreference';
import { useTasksSurfaceStore } from './tasksSurfaceStore';

describe('Tasks status filter restoration', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    useTasksSurfaceStore.setState({ filtersByScope: {} });
  });

  it.each<TaskStatusScope>(['completed', 'all', 'active'])(
    'restores %s together with Sprint after navigation or reload',
    status => {
      const scope = taskFilterScopeKey('person@example.com', 'workspace');
      useTasksSurfaceStore.getState().setCycleFilter(scope, { cycleStartDate: 'all', status });
      useTasksSurfaceStore.setState({ filtersByScope: readTaskFilterPreferences() });
      expect(useTasksSurfaceStore.getState().filtersByScope[scope!]).toEqual({
        cycleStartDate: 'all',
        includeCycleless: true,
        status,
      });
    }
  );

  it('keeps status choices isolated by authenticated user and workspace', () => {
    const first = taskFilterScopeKey('person@example.com', 'one')!;
    const second = taskFilterScopeKey('person@example.com', 'two')!;
    const other = taskFilterScopeKey('other@example.com', 'one')!;
    useTasksSurfaceStore.getState().setCycleFilter(first, { status: 'completed' });
    expect(readTaskFilterPreferences()[first].status).toBe('completed');
    expect(readTaskFilterPreferences()[second]).toBeUndefined();
    expect(readTaskFilterPreferences()[other]).toBeUndefined();
    useTasksSurfaceStore.getState().setCycleFilter(null, { status: 'all' });
    expect(Object.keys(readTaskFilterPreferences())).toEqual([first]);
  });

  it('preserves legacy Sprint preferences and rejects invalid status values', () => {
    const scope = taskFilterScopeKey('person@example.com', 'one')!;
    window.sessionStorage.setItem(
      'aglit:tasks:sprint-filter:v1',
      JSON.stringify({ [scope]: { cycleStartDate: 'all', includeCycleless: false } })
    );
    expect(readTaskFilterPreferences()[scope]).toEqual({
      cycleStartDate: 'all',
      includeCycleless: false,
    });
    useTasksSurfaceStore.getState().setCycleFilter(scope, { status: 'foreign' as TaskStatusScope });
    expect(useTasksSurfaceStore.getState().filtersByScope[scope]).toBeUndefined();
  });
});
