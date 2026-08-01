import { getLatestTaskActivity, shouldPreferTaskDefinition } from './taskSummaryFreshness';

describe('task summary freshness', () => {
  it('keeps a newer task definition ahead of a stale chat-session snapshot', () => {
    const taskUpdatedAt = '2026-08-01T00:45:37.492Z';
    const sessionUpdatedAt = '2026-07-31T13:45:37.492Z';

    expect(shouldPreferTaskDefinition(taskUpdatedAt, sessionUpdatedAt)).toBe(true);
    expect(getLatestTaskActivity(taskUpdatedAt, sessionUpdatedAt)).toBe(taskUpdatedAt);
  });

  it('uses newer live session activity when it actually advances past the task record', () => {
    const taskUpdatedAt = '2026-07-31T13:45:37.492Z';
    const sessionUpdatedAt = '2026-08-01T00:45:37.492Z';

    expect(shouldPreferTaskDefinition(taskUpdatedAt, sessionUpdatedAt)).toBe(false);
    expect(getLatestTaskActivity(taskUpdatedAt, sessionUpdatedAt)).toBe(sessionUpdatedAt);
  });

  it('prefers the task source of truth when timestamps are equal or missing', () => {
    expect(shouldPreferTaskDefinition('2026-08-01T00:45:37.492Z', '2026-08-01T00:45:37.492Z')).toBe(
      true
    );
    expect(shouldPreferTaskDefinition(undefined, undefined)).toBe(true);
  });
});
