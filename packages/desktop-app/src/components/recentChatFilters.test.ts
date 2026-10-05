import type { P1ChatConversationSummary } from '@aglit-ai/types';
import {
  DEFAULT_RECENT_CHAT_FILTERS as defaults,
  matchesRecentChatFilters,
  matchesRecentChatScope,
  matchesRecentChatSearch,
  persistRecentChatFilters,
  readRecentChatFilters,
  recentChatFilterScopeKey,
  recentChatTaskMetadata,
} from './recentChatFilters';

const chat = (deviceId = 'mike', workspaceId = 'squad'): P1ChatConversationSummary => ({
  id: 'chat-1',
  agentId: 'mike-agent',
  agentName: 'Mike',
  title: 'Plan sprint',
  lastActivity: '2026-10-04T12:00:00',
  status: 'completed',
  messageCount: 2,
  toolExecutionCount: 0,
  hasErrors: false,
  sessionContext: { deviceId, workspaceId },
});
const metadata = {
  projectId: 'project-1',
  tags: ['feature'],
  cycleStartDate: '2026-09-28',
  workedCycleStartDates: ['2026-10-05'],
};

describe('Recent Chats employee and applicable Tasks filters', () => {
  it('searches loaded authorized chat titles and previews without requiring server indexing', () => {
    expect(matchesRecentChatSearch(chat(), 'PLAN SPRINT')).toBe(true);
    expect(matchesRecentChatSearch({ ...chat(), preview: 'Delivery confirmed' }, 'confirmed')).toBe(
      true
    );
    expect(matchesRecentChatSearch(chat(), 'other')).toBe(false);
    expect(matchesRecentChatSearch(chat(), ' ')).toBe(false);
  });
  it('narrows Mike, rejects other devices/workspaces/agents and unknown ownership', () => {
    const scope = { deviceId: 'mike', workspaceId: 'squad', agentId: 'mike-agent' };
    expect(matchesRecentChatScope(chat(), scope)).toBe(true);
    expect(matchesRecentChatScope(chat('miki'), scope)).toBe(false);
    expect(matchesRecentChatScope(chat('mike', 'private'), scope)).toBe(false);
    expect(matchesRecentChatScope({ ...chat(), agentId: 'miki-agent' }, scope)).toBe(false);
    expect(matchesRecentChatScope({ ...chat(), sessionContext: undefined }, scope)).toBe(false);
  });
  it('updates immediately with employee selection, and supports an omitted all-employee scope', () => {
    const rows = [chat(), chat('miki')];
    expect(rows.filter(row => matchesRecentChatScope(row, { deviceId: 'mike' }))).toEqual([
      rows[0],
    ]);
    expect(rows.filter(row => matchesRecentChatScope(row, { deviceId: 'miki' }))).toEqual([
      rows[1],
    ]);
    expect(rows.filter(row => matchesRecentChatScope(row, {}))).toHaveLength(2);
  });
  it('ANDs project, tag, status, activity dates and planned/worked sprint membership', () => {
    const filters = {
      ...defaults,
      projectId: 'project-1',
      tag: 'feature',
      status: 'active' as const,
      cycleStartDate: '2026-10-05',
      after: '2026-10-04',
      before: '2026-10-04',
    };
    expect(matchesRecentChatFilters(chat(), true, metadata, filters, '2026-10-05')).toBe(true);
    expect(matchesRecentChatFilters(chat(), false, metadata, filters, '2026-10-05')).toBe(false);
    expect(
      matchesRecentChatFilters(chat(), true, { ...metadata, tags: [] }, filters, '2026-10-05')
    ).toBe(false);
    expect(
      matchesRecentChatFilters(
        chat(),
        true,
        metadata,
        { ...filters, projectId: 'other' },
        '2026-10-05'
      )
    ).toBe(false);
    expect(
      matchesRecentChatFilters(
        chat(),
        true,
        metadata,
        { ...filters, before: '2026-10-03' },
        '2026-10-05'
      )
    ).toBe(false);
  });
  it('uses message activity when it is available and includes the whole through-date', () => {
    expect(
      matchesRecentChatFilters(
        chat(),
        false,
        undefined,
        { ...defaults, after: '2026-10-05' },
        '2026-10-05',
        new Date('2026-10-05T12:00:00').getTime()
      )
    ).toBe(true);
    expect(
      matchesRecentChatFilters(
        { ...chat(), lastMessageActivity: '2026-10-03T23:59:00' },
        false,
        undefined,
        { ...defaults, after: '2026-10-04' },
        '2026-09-28'
      )
    ).toBe(false);
    expect(
      matchesRecentChatFilters(
        { ...chat(), lastActivity: '2026-10-04T23:59:59' },
        false,
        undefined,
        { ...defaults, before: '2026-10-04' },
        '2026-09-28'
      )
    ).toBe(true);
  });
  it('applies backlog and cycleless semantics only to task-backed chats', () => {
    expect(
      matchesRecentChatFilters(
        chat(),
        false,
        undefined,
        { ...defaults, cycleStartDate: 'backlog' },
        '2026-09-28'
      )
    ).toBe(false);
    expect(
      matchesRecentChatFilters(
        chat(),
        false,
        {},
        { ...defaults, cycleStartDate: 'backlog' },
        '2026-09-28'
      )
    ).toBe(true);
    expect(
      matchesRecentChatFilters(
        chat(),
        false,
        {},
        { ...defaults, cycleStartDate: 'current', includeCycleless: false },
        '2026-09-28'
      )
    ).toBe(false);
    expect(
      matchesRecentChatFilters(
        chat(),
        false,
        {},
        { ...defaults, cycleStartDate: 'current' },
        '2026-09-28'
      )
    ).toBe(true);
  });
  it('reads canonical authorized project ancestry, tags and cycles', () => {
    expect(
      recentChatTaskMetadata({
        categories: ['feature', 4],
        cycleStartDate: '2026-09-28',
        projectReference: { status: 'project', projectId: 'project-1', projectName: 'Work' },
      })
    ).toMatchObject({
      projectId: 'project-1',
      projectName: 'Work',
      tags: ['feature'],
      cycleStartDate: '2026-09-28',
    });
    expect(
      recentChatTaskMetadata({ projectReference: { status: 'unavailable', projectId: 'hidden' } })
        .projectId
    ).toBeUndefined();
  });
  it('preserves filters through reopening, isolates accounts/employees/workspaces, and clears to defaults', () => {
    window.sessionStorage.clear();
    const key = recentChatFilterScopeKey('allen@aglit.ai', {
      deviceId: 'mike',
      workspaceId: 'squad',
    });
    persistRecentChatFilters(key, { ...defaults, tag: 'feature', after: '2026-10-04' });
    expect(readRecentChatFilters(key)).toMatchObject({ tag: 'feature', after: '2026-10-04' });
    for (const other of [
      recentChatFilterScopeKey('other@aglit.ai', { deviceId: 'mike', workspaceId: 'squad' }),
      recentChatFilterScopeKey('allen@aglit.ai', { deviceId: 'miki', workspaceId: 'squad' }),
      recentChatFilterScopeKey('allen@aglit.ai', { deviceId: 'mike', workspaceId: 'private' }),
      recentChatFilterScopeKey('', {}),
    ])
      expect(readRecentChatFilters(other)).toEqual(defaults);
    persistRecentChatFilters(key, defaults);
    expect(readRecentChatFilters(key)).toEqual(defaults);
  });
});
