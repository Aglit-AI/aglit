export type TaskStatusScope = 'active' | 'completed' | 'all';

export type TaskFilterPreference = {
  status?: TaskStatusScope;
  creatorScope?: 'mine' | 'all';
  teamId?: string;
};

export const DEFAULT_TASK_FILTER: TaskFilterPreference = {
  status: 'all',
};

const STORAGE_KEY = 'aglit:tasks:filters:v2';

export function isTaskStatusScope(value: unknown): value is TaskStatusScope {
  return value === 'active' || value === 'completed' || value === 'all';
}

export function taskFilterScopeKey(
  email: string | null | undefined,
  deviceId: string | null | undefined
): string | null {
  const user = email?.trim().toLowerCase();
  return user ? JSON.stringify([user, deviceId?.trim() || 'local']) : null;
}

export function readTaskFilterPreferences(): Record<string, TaskFilterPreference> {
  try {
    if (typeof window === 'undefined') return {};
    const value: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, entry]) => {
        if (!entry || typeof entry !== 'object') return [];
        const preference = entry as Partial<TaskFilterPreference>;
        return [[key, {
          ...(isTaskStatusScope(preference.status) ? { status: preference.status } : {}),
          ...(preference.creatorScope === 'mine' || preference.creatorScope === 'all'
            ? { creatorScope: preference.creatorScope }
            : {}),
          ...(typeof preference.teamId === 'string' && preference.teamId.trim()
            ? { teamId: preference.teamId }
            : {}),
        }]];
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
