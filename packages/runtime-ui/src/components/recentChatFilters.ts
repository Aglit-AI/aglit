import type { P1ChatConversationSummary } from '@aglit-ai/types';
import {
  requesterEmailFromSession,
  normalizeParticipantEmails,
  ticketLabelFromSession,
} from '../utils/sessionParticipants';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';

export type RecentChatScope = {
  deviceId?: string | null;
  employeeId?: string | null;
};
export type RecentChatFilters = {
  employee: 'all' | 'selected';
  participants: 'me' | 'anyone';
  status: 'all' | 'active' | 'completed';
  tag: string;
  after: string;
  before: string;
};
export const DEFAULT_RECENT_CHAT_FILTERS: RecentChatFilters = {
  employee: 'all',
  participants: 'anyone',
  status: 'all',
  tag: 'all',
  after: '',
  before: '',
};
export type RecentChatTaskMetadata = {
  tags?: string[];
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
const string = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function matchesRecentChatParticipants(
  summary: Pick<P1ChatConversationSummary, 'sessionContext'>,
  filter: RecentChatFilters['participants'],
  account: string | null | undefined
): boolean {
  if (filter === 'anyone') return true;
  const email = account?.trim().toLowerCase();
  if (!email) return false;
  const context = record(summary.sessionContext);
  return (
    normalizeParticipantEmails(context.participantEmails).includes(email) ||
    normalizeParticipantEmails(context.squadParticipantEmails).includes(email) ||
    requesterEmailFromSession(context) === email
  );
}

export function matchesRecentChatSearch(
  summary: P1ChatConversationSummary,
  query: string,
  ticketLabel?: string | null
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  return (
    Boolean(needle) &&
    [
      summary.title,
      summary.preview,
      ticketLabel,
      ticketLabelFromSession(summary.sessionContext),
      resolveSessionTaskId(summary),
    ].some(value => string(value).toLocaleLowerCase().includes(needle))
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
    (!scope.employeeId || summary.employeeId === scope.employeeId)
  );
}

export function recentChatTaskMetadata(task: unknown): RecentChatTaskMetadata {
  const value = record(task);
  return {
    tags: Array.isArray(value.categories)
      ? value.categories.filter((tag): tag is string => typeof tag === 'string')
      : [],
  };
}

export function matchesRecentChatFilters(
  summary: P1ChatConversationSummary,
  active: boolean,
  metadata: RecentChatTaskMetadata | undefined,
  filters: RecentChatFilters,
  visibleActivityMs?: number
): boolean {
  if (filters.status !== 'all' && active !== (filters.status === 'active')) return false;
  if (filters.tag !== 'all' && !metadata?.tags?.includes(filters.tag)) return false;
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
  _scope: RecentChatScope = {}
): string | null {
  return account?.trim() ? JSON.stringify([account.trim().toLowerCase()]) : null;
}
const storageKey = (scope: string) => 'aglit:recent-chat-filters:v2:' + scope;
export function readRecentChatFilters(scope: string | null): RecentChatFilters {
  try {
    if (!scope || typeof window === 'undefined') return { ...DEFAULT_RECENT_CHAT_FILTERS };
    const value = record(JSON.parse(window.localStorage.getItem(storageKey(scope)) || '{}'));
    return {
      ...DEFAULT_RECENT_CHAT_FILTERS,
      employee: value.employee === 'selected' ? 'selected' : 'all',
      participants: value.participants === 'me' ? 'me' : 'anyone',
      status: value.status === 'active' || value.status === 'completed' ? value.status : 'all',
      tag: string(value.tag) || 'all',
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
      window.localStorage.setItem(storageKey(scope), JSON.stringify(filters));
    if (scope && typeof window !== 'undefined') window.dispatchEvent(new Event('aglit:recent-chat-filters'));
  } catch {
    /* best effort */
  }
}
