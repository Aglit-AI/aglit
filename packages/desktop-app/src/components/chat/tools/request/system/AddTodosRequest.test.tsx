import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it } from '@jest/globals';

jest.mock('../../../../../utils/sessionAssetUtils', () => ({
  resolveSessionAssetSrc: (candidates: Array<string | undefined>) =>
    candidates.find((candidate): candidate is string => typeof candidate === 'string') ?? null,
}));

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
  it('shows the requested items and count', async () => {
    const { host, cleanup } = await renderRequest(
      <AddTodosRequest
        args={{
          items: ['Ship build', 'Verify tests'],
          x_aglit_ai_tool_reason: 'UI: Add tasks',
        }}
      />
    );

    expect(host.textContent).not.toContain('Add Todos');
    expect(host.textContent).not.toContain('UI: Add tasks');
    expect(host.textContent).toContain('Count: 2');
    expect(host.textContent).toContain('Ship build');
    expect(host.textContent).toContain('Verify tests');

    await cleanup();
  });

  it('handles missing items gracefully', async () => {
    // If args are missing, the preview should still render.
    const { host, cleanup } = await renderRequest(<AddTodosRequest args={{}} />);

    expect(host.textContent).toContain('Count: 0');

    await cleanup();
  });

  it('falls back to single-item payloads', async () => {
    const { host, cleanup } = await renderRequest(
      <AddTodosRequest
        args={{
          action: 'add',
          content: 'Follow up with design team',
        }}
      />
    );

    expect(host.textContent).toContain('Count: 1');
    expect(host.textContent).toContain('Follow up with design team');

    await cleanup();
  });
});
