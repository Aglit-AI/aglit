import { describe, expect, it } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { ViewTodosResponse } from './ViewTodosResponse';
import type { ReactElement } from 'react';

const renderResponse = async (element: ReactElement) => {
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

describe('ViewTodosResponse', () => {
  it('renders the todo summary and list', async () => {
    // Ensure the summary badge and list content render from tool output.
    const { host, cleanup } = await renderResponse(
      <ViewTodosResponse
        args={{}}
        result={{
          items: [
            { id: '1', content: 'Plan release', status: 'pending' },
            { id: '2', content: 'Ship release', status: 'completed' },
          ],
          summary: {
            total: 2,
            pending: 1,
            inProgress: 0,
            completed: 1,
            cancelled: 0,
          },
          canFinalize: false,
        }}
      />
    );

    expect(host.textContent).toContain('Todo List');
    expect(host.textContent).toContain('1/2 done');
    expect(host.textContent).toContain('Plan release');
    expect(host.textContent).toContain('Ship release');

    await cleanup();
  });

  it('renders empty state when no items exist', async () => {
    // An empty response should use the "No todos" placeholder.
    const { host, cleanup } = await renderResponse(
      <ViewTodosResponse args={{}} result={{ items: [], summary: null, canFinalize: false }} />
    );

    expect(host.textContent).toContain('No todos');

    await cleanup();
  });
});
