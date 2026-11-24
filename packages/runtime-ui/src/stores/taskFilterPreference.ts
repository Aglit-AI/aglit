import type { TaskStatusBucket } from '../components/tasks/taskStatus';

const TASK_COLUMN_IDS: readonly TaskStatusBucket[] = [
  'draft', 'active', 'paused', 'ready_for_review', 'completed', 'cancelled',
];

export const DEFAULT_TASK_RANGE_DAYS = 7;

export type TaskFilterPreference = {
  /** Board columns to show; absent means every column. */
  columns?: TaskStatusBucket[];
  creatorScope?: 'mine' | 'all';
  teamId?: string;
  /** Worked-between range as local YYYY-MM-DD; absent means the rolling past 7 days. */
  range?: { from: string; to: string };
};

export const DEFAULT_TASK_FILTER: TaskFilterPreference = {};

const STORAGE_KEY = 'aglit:tasks:filters:v3';
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function isTaskColumnList(value: unknown): value is TaskStatusBucket[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every(column => TASK_COLUMN_IDS.includes(column as TaskStatusBucket));
}

export function isTaskDateRange(value: unknown): value is { from: string; to: string } {
  if (!value || typeof value !== 'object') return false;
  const { from, to } = value as { from?: unknown; to?: unknown };
  return typeof from === 'string' && typeof to === 'string' &&
    DATE_KEY.test(from) && DATE_KEY.test(to) && from <= to;
}

export function localDateKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The rolling default: today and the six days before it. */
export function defaultTaskRange(nowMs: number): { from: string; to: string } {
  const today = new Date(nowMs);
  const from = new Date(today);
  from.setDate(from.getDate() - (DEFAULT_TASK_RANGE_DAYS - 1));
  return { from: localDateKey(from), to: localDateKey(today) };
}

/** Local-midnight bounds: [start of from, start of the day after to). */
export function taskRangeBoundsMs(range: { from: string; to: string }): { startMs: number; endMs: number } {
  const end = new Date(`${range.to}T00:00:00`);
  end.setDate(end.getDate() + 1);
  return { startMs: Date.parse(`${range.from}T00:00:00`), endMs: end.getTime() };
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
          ...(isTaskColumnList(preference.columns) ? { columns: preference.columns } : {}),
          ...(preference.creatorScope === 'mine' || preference.creatorScope === 'all'
            ? { creatorScope: preference.creatorScope }
            : {}),
          ...(typeof preference.teamId === 'string' && preference.teamId.trim()
            ? { teamId: preference.teamId }
            : {}),
          ...(isTaskDateRange(preference.range) ? { range: preference.range } : {}),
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
