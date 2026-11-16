import { create } from 'zustand';
import {
  DEFAULT_TASK_FILTER,
  isTaskCycleSelection,
  isTaskCycleSelections,
  isTaskStatusScope,
  persistTaskFilterPreferences,
  readTaskFilterPreferences,
  type TaskFilterPreference,
} from './taskFilterPreference';
import {
  persistTaskProjectGroupingPreference,
  readTaskProjectGroupingPreference,
} from './taskProjectGroupingPreference';

export type TasksSurfaceView = 'list' | 'board' | 'timeline';

type TaskEmployeeSelection = { scopeKey: string; employeeId: string | null };
const EMPLOYEE_SELECTION_STORAGE_KEY = 'aglit:tasks:employee-selection:v1';

// A tab-local preference only: the directory still resolves and authorizes task scope.
function readEmployeeSelection(): TaskEmployeeSelection | null {
  try {
    if (typeof window === 'undefined') return null;
    const value: unknown = JSON.parse(
      window.sessionStorage.getItem(EMPLOYEE_SELECTION_STORAGE_KEY) || 'null'
    );
    if (!value || typeof value !== 'object') return null;
    const selection = value as Partial<TaskEmployeeSelection>;
    if (
      typeof selection.scopeKey !== 'string' ||
      !selection.scopeKey ||
      !(
        selection.employeeId === null ||
        (typeof selection.employeeId === 'string' && selection.employeeId.length > 0)
      )
    )
      return null;
    return { scopeKey: selection.scopeKey, employeeId: selection.employeeId };
  } catch {
    return null;
  }
}

function persistEmployeeSelection(selection: TaskEmployeeSelection) {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(EMPLOYEE_SELECTION_STORAGE_KEY, JSON.stringify(selection));
    }
  } catch {
    // Storage may be unavailable; keep the current tab's in-memory selection usable.
  }
}

type TasksSurfaceState = {
  filtersByScope: Record<string, TaskFilterPreference>;
  setCycleFilter: (scopeKey: string | null, update: Partial<TaskFilterPreference>) => void;
  view: TasksSurfaceView;
  organizeByProjects: boolean;
  setOrganizeByProjects: (value: boolean) => void;
  focusedTaskId: string | null;
  employeeSelection: TaskEmployeeSelection | null;
  setEmployeeSelection: (selection: TaskEmployeeSelection) => void;
  setView: (view: TasksSurfaceView) => void;
  setFocusedTaskId: (taskId: string | null | undefined) => void;
  clearFocusedTaskId: () => void;
  hydrateFromLocation: () => void;
};

const normalizeFocusedTaskId = (value: string | null | undefined): string | null => {
  const normalized = value?.trim() ?? '';
  return normalized.length > 0 ? normalized : null;
};

const readViewFromLocation = (): TasksSurfaceView => {
  if (typeof window === 'undefined') {
    return 'board';
  }
  const view = new URLSearchParams(window.location.search).get('view');
  return view === 'list' || view === 'timeline' ? view : 'board';
};

const readFocusedTaskIdFromLocation = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const params = new URLSearchParams(window.location.search);
  const queryTaskId = normalizeFocusedTaskId(params.get('taskId') ?? params.get('task'));
  if (queryTaskId) {
    return queryTaskId;
  }
  const match = /^\/tasks\/([^/?#]+)/.exec(window.location.pathname);
  if (!match?.[1]) {
    return null;
  }
  try {
    return normalizeFocusedTaskId(decodeURIComponent(match[1]));
  } catch {
    return normalizeFocusedTaskId(match[1]);
  }
};

export const useTasksSurfaceStore = create<TasksSurfaceState>(set => ({
  filtersByScope: readTaskFilterPreferences(),
  setCycleFilter: (scopeKey, update) => {
    if (
      !scopeKey ||
      (update.cycleStartDate !== undefined && !isTaskCycleSelection(update.cycleStartDate)) ||
      (update.cycleStartDates !== undefined && !isTaskCycleSelections(update.cycleStartDates)) ||
      (update.creatorScope !== undefined && !['mine', 'all'].includes(update.creatorScope)) ||
      (update.projectId !== undefined && !update.projectId.trim()) ||
      (update.teamId !== undefined && !update.teamId.trim()) ||
      (update.status !== undefined && !isTaskStatusScope(update.status))
    )
      return;
    set(state => {
      const filtersByScope = {
        ...state.filtersByScope,
        [scopeKey]: { ...(state.filtersByScope[scopeKey] ?? DEFAULT_TASK_FILTER), ...update },
      };
      persistTaskFilterPreferences(filtersByScope);
      return { filtersByScope };
    });
  },
  view: readViewFromLocation(),
  organizeByProjects: readTaskProjectGroupingPreference(),
  setOrganizeByProjects: organizeByProjects => {
    persistTaskProjectGroupingPreference(organizeByProjects);
    set({ organizeByProjects });
  },
  focusedTaskId: readFocusedTaskIdFromLocation(),
  employeeSelection: readEmployeeSelection(),
  setEmployeeSelection: employeeSelection => {
    persistEmployeeSelection(employeeSelection);
    set({ employeeSelection });
  },
  setView: view => set({ view }),
  setFocusedTaskId: taskId => set({ focusedTaskId: normalizeFocusedTaskId(taskId) }),
  clearFocusedTaskId: () => set({ focusedTaskId: null }),
  hydrateFromLocation: () =>
    set({
      view: readViewFromLocation(),
      focusedTaskId: readFocusedTaskIdFromLocation(),
    }),
}));
