import { describe, expect, it } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { TodoListSnapshot } from './TodoListSnapshot';
import type { ReactElement } from 'react';

const renderSnapshot = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  await act(async () => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    },
  };
};

describe('TodoListSnapshot', () => {
  it('renders empty state when there are no todos', async () => {
    // Empty snapshots should render a friendly placeholder.
    const { host, cleanup } = await renderSnapshot(<TodoListSnapshot todos={[]} />);

    expect(host.textContent).toContain('No todos in list');

    await cleanup();
  });

  it('renders counts and truncates long lists', async () => {
    // Validate status counters and "more items" footer.
    const todos = [
      { id: '1', content: 'Task 1', status: 'pending' as const },
      { id: '2', content: 'Task 2', status: 'completed' as const },
      { id: '3', content: 'Task 3', status: 'cancelled' as const, cancelledType: 'blocked' },
      { id: '4', content: 'Task 4', status: 'in_progress' as const },
    ];

    const { host, cleanup } = await renderSnapshot(
      <TodoListSnapshot todos={todos} maxItems={2} />
    );

    expect(host.textContent).toContain('+ 2 more items');
    expect(host.textContent).toContain('1 done');
    expect(host.textContent).toContain('1 in progress');
    expect(host.textContent).toContain('1 pending');
    expect(host.textContent).toContain('1 cancelled');
    expect(host.textContent).toContain('Task 1');
    expect(host.textContent).toContain('Task 2');
    expect(host.textContent).not.toContain('Task 3');

    await cleanup();
  });

  it('shows cancel reason when present', async () => {
    // Cancelled tasks should include their reason text.
    const { host, cleanup } = await renderSnapshot(
      <TodoListSnapshot
        todos={[
          {
            id: '5',
            content: 'Blocked task',
            status: 'cancelled',
            cancelledReason: 'Dependency missing',
          },
        ]}
      />
    );

    expect(host.textContent).toContain('Reason: Dependency missing');

    await cleanup();
  });
});