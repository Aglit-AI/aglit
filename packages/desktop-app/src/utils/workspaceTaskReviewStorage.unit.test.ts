/** @jest-environment jsdom */

import {
  extractWorkspaceTaskReviewTitle,
  getWorkspaceTaskReviewStorageKey,
  persistWorkspaceTaskReviewUpdate,
  readWorkspaceTaskReviewUpdate,
} from './workspaceTaskReviewStorage';

describe('workspace task review storage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('scopes the latest update by workspace and agent', () => {
    persistWorkspaceTaskReviewUpdate(
      { workspaceId: 'workspace-a', agentId: 'agent-a' },
      {
        text: 'Three tasks are active and one needs attention.',
        markdown: '# Workspace audit\n\nDetailed audit',
        updatedAt: 1234,
        rangeStartMs: 1000,
      }
    );

    expect(
      readWorkspaceTaskReviewUpdate({ workspaceId: 'workspace-a', agentId: 'agent-a' })
    ).toEqual({
      text: 'Three tasks are active and one needs attention.',
      markdown: '# Workspace audit\n\nDetailed audit',
      updatedAt: 1234,
      rangeStartMs: 1000,
    });
    expect(
      readWorkspaceTaskReviewUpdate({ workspaceId: 'workspace-a', agentId: 'agent-b' })
    ).toBeNull();
  });

  it('migrates the previous week-scoped storage entry', () => {
    window.localStorage.setItem(
      'aglit:task-review-update:workspace-a:agent-a:1000',
      JSON.stringify({
        text: 'The saved workspace update remains available.',
        markdown: 'Detailed audit',
        updatedAt: 4321,
      })
    );

    expect(
      readWorkspaceTaskReviewUpdate({
        workspaceId: 'workspace-a',
        agentId: 'agent-a',
        legacyRangeStartMs: 1000,
      })
    ).toEqual({
      text: 'The saved workspace update remains available.',
      markdown: 'Detailed audit',
      updatedAt: 4321,
      rangeStartMs: 1000,
    });
    expect(
      window.localStorage.getItem(
        getWorkspaceTaskReviewStorageKey({ workspaceId: 'workspace-a', agentId: 'agent-a' })
      )
    ).toContain('The saved workspace update remains available.');
  });

  it('extracts concise title-like text instead of a bulky audit heading', () => {
    expect(
      extractWorkspaceTaskReviewTitle(
        '# Task updates\n\n## Latest workspace audit\n\nSummary: Two tasks are active; one is blocked on flaky browser tooling.\n\nTodos:\n- [ ] Retry browser proof'
      )
    ).toBe('Two tasks are active; one is blocked on flaky browser tooling.');

    expect(
      extractWorkspaceTaskReviewTitle(
        '# Task updates\n\nThe workspace is on track with the release. Additional audit detail follows.'
      )
    ).toBe('The workspace is on track with the release.');
  });
});
