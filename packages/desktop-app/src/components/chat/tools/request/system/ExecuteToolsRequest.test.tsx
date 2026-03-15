import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../../../../../utils/sessionAssetUtils', () => ({
  resolveSessionAssetSrc: (candidates: Array<string | undefined>) =>
    candidates.find((candidate): candidate is string => typeof candidate === 'string') ?? null,
}));

import { ExecuteToolsRequest } from './index';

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

describe('ExecuteToolsRequest', () => {
  it('shows only approval-required calls when wrapper approval is pending', async () => {
    const { host, cleanup } = await renderRequest(
      <ExecuteToolsRequest
        args={{
          calls: [
            { name: 'p1_file', requiresApproval: true, arguments: { action: 'view' } },
            { name: 'p1_system', requiresApproval: false, arguments: { action: 'wait' } },
          ],
        }}
        _meta={{ approvalStatus: 'pending' }}
      />
    );

    expect(host.textContent).toContain('Count1');
    expect(host.textContent).toContain('p1_file');
    expect(host.textContent).not.toContain('p1_system');

    await cleanup();
  });

  it('falls back to showing all calls when requiresApproval flags are absent', async () => {
    const { host, cleanup } = await renderRequest(
      <ExecuteToolsRequest
        args={{
          calls: [{ name: 'p1_file' }, { name: 'p1_system' }],
        }}
        _meta={{ approvalStatus: 'pending' }}
      />
    );

    expect(host.textContent).toContain('Count2');
    expect(host.textContent).toContain('p1_file');
    expect(host.textContent).toContain('p1_system');

    await cleanup();
  });
});
