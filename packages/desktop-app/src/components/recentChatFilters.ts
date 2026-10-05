import type { P1ChatConversationSummary } from '@aglit-ai/types';
import { matchesTaskCycle } from './tasks/taskCycleFilter';
import { isTaskCycleSelection, type TaskFilterPreference } from '../stores/taskFilterPreference';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';

export type RecentChatScope = {
  deviceId?: string | null;
  workspaceId?: string | null;
  agentId?: string | null;
};
export type RecentChatFilters = TaskFilterPreference & {
  status: 'all' | 'active' | 'completed';
  projectId: string;
  tag: string;
  after: string;
  before: string;
};
export const DEFAULT_RECENT_CHAT_FILTERS: RecentChatFilters = {
  status: 'all',
  projectId: 'all',
  tag: 'all',
  cycleStartDate: 'all',
  includeCycleless: true,
  after: '',
  before: '',
};
export type RecentChatTaskMetadata = {
  projectId?: string;
  projectName?: string;
  tags?: string[];
  cycleStartDate?: string;
  workedCycleStartDates?: string[];
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
const string = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function matchesRecentChatSearch(
  summary: P1ChatConversationSummary,
  query: string
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return (
    Boolean(needle) &&
    [summary.title, summary.preview].some(value =>
      string(value).toLocaleLowerCase().includes(needle)
    )
  );
}

/** Display filtering never grants access; callers supply already authorized summaries. */
export function matchesRecentChatScope(
  summary: P1ChatConversationSummary,
  scope: RecentChatScope
): boolean {
  const context = record(summary.sessionContext);
  return (
    (!scope.deviceId || string(context.deviceId) === scope.deviceId) &&
    (!scope.workspaceId || string(context.workspaceId) === scope.workspaceId) &&
    (!scope.agentId || summary.agentId === scope.agentId)
  );
}

export function recentChatTaskMetadata(task: unknown): RecentChatTaskMetadata {
  const value = record(task);
  const project = record(value.projectReference);
  return {
    ...(value.kind === 'project'
      ? { projectId: string(value.id), projectName: string(value.name) }
      : project.status === 'project'
        ? { projectId: string(project.projectId), projectName: string(project.projectName) }
        : {}),
    tags: Array.isArray(value.categories)
      ? value.categories.filter((tag): tag is string => typeof tag === 'string')
      : [],
    cycleStartDate: string(value.cycleStartDate),
    workedCycleStartDates: Array.isArray(value.workedCycleStartDates)
      ? value.workedCycleStartDates.filter((date): date is string => typeof date === 'string')
      : [],
  };
}

export function matchesRecentChatFilters(
  summary: P1ChatConversationSummary,
  active: boolean,
  metadata: RecentChatTaskMetadata | undefined,
  filters: RecentChatFilters,
  currentCycleStartDate: string,
  visibleActivityMs?: number
): boolean {
  if (filters.status !== 'all' && active !== (filters.status === 'active')) return false;
  if (filters.projectId === 'unassigned' && !metadata && resolveSessionTaskId(summary))
    return false;
  if (
    filters.projectId !== 'all' &&
    (filters.projectId === 'unassigned'
      ? Boolean(metadata?.projectId)
      : metadata?.projectId !== filters.projectId)
  )
    return false;
  if (filters.tag !== 'all' && !metadata?.tags?.includes(filters.tag)) return false;
  // A planning sprint is only meaningful for a task-backed chat. Never infer it from activity.
  if (
    filters.cycleStartDate !== 'all' &&
    (!metadata || !matchesTaskCycle(metadata, filters, currentCycleStartDate))
  )
    return false;
  const context = record(summary.sessionContext);
  const activity = new Date(
    visibleActivityMs ??
      (string(record(summary).lastMessageActivity) ||
        string(context.lastMessageActivity) ||
        summary.lastActivity)
  );
  if (filters.after && !(activity >= new Date(filters.after + 'T00:00:00'))) return false;
  if (filters.before) {
    const end = new Date(filters.before + 'T00:00:00');
    end.setDate(end.getDate() + 1);
    if (!(activity < end)) return false;
  }
  return true;
}

export function recentChatFilterScopeKey(
  account: string | null | undefined,
  scope: RecentChatScope
): string | null {
  return account?.trim()
    ? JSON.stringify([
        account.trim().toLowerCase(),
        scope.deviceId ?? '',
        scope.workspaceId ?? '',
        scope.agentId ?? '',
      ])
    : null;
}
const storageKey = (scope: string) => 'aglit:recent-chat-filters:v1:' + scope;
export function readRecentChatFilters(scope: string | null): RecentChatFilters {
  try {
    if (!scope || typeof window === 'undefined') return { ...DEFAULT_RECENT_CHAT_FILTERS };
    const value = record(JSON.parse(window.sessionStorage.getItem(storageKey(scope)) || '{}'));
    return {
      ...DEFAULT_RECENT_CHAT_FILTERS,
      status: value.status === 'active' || value.status === 'completed' ? value.status : 'all',
      projectId: string(value.projectId) || 'all',
      tag: string(value.tag) || 'all',
      cycleStartDate: isTaskCycleSelection(value.cycleStartDate) ? value.cycleStartDate : 'all',
      includeCycleless: typeof value.includeCycleless === 'boolean' ? value.includeCycleless : true,
      after: /^\d{4}-\d{2}-\d{2}$/.test(string(value.after)) ? string(value.after) : '',
      before: /^\d{4}-\d{2}-\d{2}$/.test(string(value.before)) ? string(value.before) : '',
    };
  } catch {
    return { ...DEFAULT_RECENT_CHAT_FILTERS };
  }
}
export function persistRecentChatFilters(scope: string | null, filters: RecentChatFilters): void {
  try {
    if (scope && typeof window !== 'undefined')
      window.sessionStorage.setItem(storageKey(scope), JSON.stringify(filters));
  } catch {
    /* best effort */
  }
}
