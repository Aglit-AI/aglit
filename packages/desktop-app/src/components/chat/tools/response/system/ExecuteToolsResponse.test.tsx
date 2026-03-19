import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { ExecuteToolsResponse } from './index';

jest.mock('../../../../../utils/sessionAssetUtils', () => ({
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
  it('hides detailed preview payload in await_results mode', async () => {
    const { host, cleanup } = await renderResponse(
      <ExecuteToolsResponse
        args={{ tools: [{ toolName: 'p1_photos' }] }}
        _meta={{
          result: {
            mode: 'await_results',
            successCount: 1,
            failureCount: 1,
            results: [{ index: 0, toolName: 'p1_photos' }],
          },
        }}
      />
    );

    expect(host.textContent).toContain('await_results');
    expect(host.textContent).not.toContain('"toolName": "p1_photos"');

    await cleanup();
  });

  it('shows detailed preview payload for non-await modes', async () => {
    const { host, cleanup } = await renderResponse(
      <ExecuteToolsResponse
        args={{ tools: [{ toolName: 'p1_photos' }] }}
        _meta={{
          result: {
            mode: 'fire_and_forget',
            successCount: 1,
            failureCount: 0,
            results: [{ index: 0, toolName: 'p1_photos' }],
          },
        }}
      />
    );

    expect(host.textContent).toContain('fire_and_forget');
    expect(host.textContent).toContain('"toolName": "p1_photos"');

    await cleanup();
  });
});
