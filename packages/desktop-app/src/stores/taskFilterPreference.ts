import { timelineDayKey } from '../components/tasks/taskTimelineDate';

export type TaskStatusScope = 'active' | 'completed' | 'all';

export type TaskFilterPreference = {
  cycleStartDate: string;
  includeCycleless: boolean;
  status?: TaskStatusScope;
};

export const DEFAULT_TASK_FILTER: TaskFilterPreference = {
  cycleStartDate: 'current',
  includeCycleless: true,
};

const STORAGE_KEY = 'aglit:tasks:sprint-filter:v1';

export function isTaskStatusScope(value: unknown): value is TaskStatusScope {
  return value === 'active' || value === 'completed' || value === 'all';
}

export function taskFilterScopeKey(
  email: string | null | undefined,
  workspaceId: string | null | undefined
): string | null {
  const user = email?.trim().toLowerCase();
  return user ? JSON.stringify([user, workspaceId?.trim() || 'default']) : null;
}

export function isTaskCycleSelection(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (['all', 'current', 'backlog'].includes(value) ||
      (/^\d{4}-\d{2}-\d{2}$/.test(value) &&
        timelineDayKey(value) === value &&
        new Date(`${value}T12:00:00`).getDay() === 1))
  );
}

export function readTaskFilterPreferences(): Record<string, TaskFilterPreference> {
  try {
    if (typeof window === 'undefined') return {};
    const value: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, entry]) => {
        if (!entry || typeof entry !== 'object') return [];
        const preference = entry as Partial<TaskFilterPreference>;
        return isTaskCycleSelection(preference.cycleStartDate) &&
          typeof preference.includeCycleless === 'boolean'
          ? [
              [
                key,
                {
                  cycleStartDate: preference.cycleStartDate,
                  includeCycleless: preference.includeCycleless,
                  ...(isTaskStatusScope(preference.status) ? { status: preference.status } : {}),
                },
              ],
            ]
          : [];
      })
    );
  } catch {
    return {};
  }
}

export function persistTaskFilterPreferences(
  preferences: Record<string, TaskFilterPreference>
): void {
  try {
    if (typeof window !== 'undefined')
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // The existing surface store still preserves explicit choices during navigation.
  }
}
