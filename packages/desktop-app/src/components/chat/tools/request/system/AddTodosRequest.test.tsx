import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it } from '@jest/globals';

import { AddTodosRequest } from './AddTodosRequest';

const renderRequest = async (element: ReactElement) => {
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

describe('AddTodosRequest', () => {
  it('shows the reason and requested items', async () => {
    // The request preview should surface the reason and item count.
    const { host, cleanup } = await renderRequest(
      <AddTodosRequest
        args={{
          items: ['Ship build', 'Verify tests'],
          x_aglit_ai_tool_reason: 'UI: Add tasks',
        }}
      />
    );

    expect(host.textContent).toContain('Add Todos');
    expect(host.textContent).toContain('UI: Add tasks');
    expect(host.textContent).toContain('Adding 2 items');
    expect(host.textContent).toContain('Ship build');
    expect(host.textContent).toContain('Verify tests');

    await cleanup();
  });

  it('handles missing items gracefully', async () => {
    // If args are missing, the preview should still render.
    const { host, cleanup } = await renderRequest(<AddTodosRequest args={{}} />);

    expect(host.textContent).toContain('Adding 0 items');

    await cleanup();
  });
});
