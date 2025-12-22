import { describe, expect, it } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { AddTodosResponse } from './AddTodosResponse';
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

describe('AddTodosResponse', () => {
  it('shows added count and renders snapshot items', async () => {
    // Ensure typed output is reflected in the summary and list snapshot.
    const { host, cleanup } = await renderResponse(
      <AddTodosResponse
        args={{}}
        result={{
          addedCount: 2,
          addedItems: [
            { id: 'a', content: 'Write docs' },
            { id: 'b', content: 'Ship release' },
          ],
          summary: { total: 2, pending: 2, inProgress: 0, completed: 0, cancelled: 0 },
        }}
      />
    );

    expect(host.textContent).toContain('Added 2 todos');
    expect(host.textContent).toContain('0/2 done');
    expect(host.textContent).toContain('Write docs');
    expect(host.textContent).toContain('Ship release');

    await cleanup();
  });

  it('handles error state without typed output', async () => {
    // The response should gracefully indicate failure when metadata is missing.
    const { host, cleanup } = await renderResponse(
      <AddTodosResponse args={{}} result={null} isError={true} />
    );

    expect(host.textContent).toContain('Failed to add todos');

    await cleanup();
  });
});
