import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { ExecuteToolsResponse } from './index';

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (candidates: Array<string | undefined>) =>
    candidates.find((candidate): candidate is string => typeof candidate === 'string') ?? null,
}));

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

describe('ExecuteToolsResponse', () => {
  it('renders child previews without dumping aggregate await_results payload', async () => {
    const { host, cleanup } = await renderResponse(
      <ExecuteToolsResponse
        args={{ calls: [{ name: 'p1_photos', arguments: { action: 'list' } }] }}
        _meta={{
          result: {
            mode: 'await_results',
            successCount: 1,
            failureCount: 1,
            results: [
              {
                index: 0,
                toolName: 'p1_photos',
                status: 'completed',
                result: { content: [{ type: 'text', text: 'Found 3 photos' }] },
              },
            ],
          },
        }}
      />
    );

    expect(host.textContent).toContain('p1_photos');
    expect(host.textContent).toContain('list');
    expect(host.textContent).toContain('Found 3 photos');
    expect(host.textContent).not.toContain('await_results');
    expect(host.textContent).not.toContain('"toolName": "p1_photos"');

    await cleanup();
  });

  it('uses a scroll container for child previews in non-await modes', async () => {
    const { host, cleanup } = await renderResponse(
      <ExecuteToolsResponse
        args={{ calls: [{ name: 'p1_photos', arguments: { action: 'list' } }] }}
        _meta={{
          result: {
            mode: 'fire_and_forget',
            successCount: 1,
            failureCount: 0,
            results: [
              {
                index: 0,
                toolName: 'p1_photos',
                status: 'completed',
                result: { content: [{ type: 'text', text: 'Found 3 photos' }] },
              },
            ],
          },
        }}
      />
    );

    expect(host.querySelector('.overflow-y-auto')).not.toBeNull();
    expect(host.textContent).toContain('p1_photos');
    expect(host.textContent).toContain('Found 3 photos');
    expect(host.textContent).not.toContain('fire_and_forget');
    expect(host.textContent).not.toContain('"toolName": "p1_photos"');

    await cleanup();
  });
});
