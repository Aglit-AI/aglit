import { describe, expect, it } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { KeyValueGrid } from './browserPreviewUtils';
import type { ReactElement } from 'react';

const renderGrid = async (element: ReactElement) => {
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

describe('KeyValueGrid', () => {
  it('filters empty values and formats arrays', async () => {
    const { host, cleanup } = await renderGrid(
      <KeyValueGrid
        rows={[
          { label: 'Name', value: 'Aglit' },
          { label: 'Empty', value: '' },
          { label: 'Tags', value: ['alpha', null, 'beta'] },
        ]}
      />
    );

    expect(host.textContent).toContain('Name');
    expect(host.textContent).toContain('Aglit');
    expect(host.textContent).toContain('Tags');
    expect(host.textContent).toContain('alpha, beta');
    expect(host.textContent).not.toContain('Empty');

    await cleanup();
  });

  it('returns null when all rows are empty', async () => {
    const { host, cleanup } = await renderGrid(
      <KeyValueGrid rows={[{ label: 'Unused', value: null }]} />
    );

    expect(host.innerHTML).toBe('');

    await cleanup();
  });
});