import { paginateTaskList, prioritizeTaskList } from './task-list-pagination';

describe('task list pagination', () => {
  it('keeps actionable tasks ahead of completed history before applying the page limit', () => {
    const tasks = [
      { id: 'completed-1', status: 'completed' },
      { id: 'completed-2', status: 'completed' },
      { id: 'paused-1', status: 'paused' },
      { id: 'active-1', status: 'active' },
      { id: 'draft-1', status: 'draft' },
    ];

    const prioritized = prioritizeTaskList(tasks, task => {
      if (task.status === 'active') return 0;
      if (task.status === 'paused') return 1;
      if (task.status === 'draft') return 2;
      return 3;
    });
    const result = paginateTaskList(prioritized, { limit: 3 });

    expect(result.page.map(task => task.id)).toEqual(['active-1', 'paused-1', 'draft-1']);
    expect(result.total).toBe(5);
    expect(result.hasMore).toBe(true);
    expect(result.nextCursor).toBe('offset:3');
  });

  it('preserves the original order within each priority bucket', () => {
    const tasks = [
      { id: 'paused-1', status: 'paused' },
      { id: 'active-1', status: 'active' },
      { id: 'paused-2', status: 'paused' },
      { id: 'active-2', status: 'active' },
    ];

    const prioritized = prioritizeTaskList(tasks, task => (task.status === 'active' ? 0 : 1));

    expect(prioritized.map(task => task.id)).toEqual([
      'active-1',
      'active-2',
      'paused-1',
      'paused-2',
    ]);
  });
});
