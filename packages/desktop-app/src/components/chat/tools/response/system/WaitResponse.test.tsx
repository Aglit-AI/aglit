import { describe, expect, it } from '@jest/globals';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';

import { WaitResponse } from './WaitResponse';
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

describe('WaitResponse', () => {
  it('uses typed metadata when available', async () => {
    const { host, cleanup } = await renderResponse(
      <WaitResponse
        args={{ seconds: 3, reason: 'Original' }}
        _meta={{
          result: {
            requestedSeconds: 3,
            effectiveSeconds: 3,
            actualSeconds: 2.5,
            reason: 'Paused for UI',
          },
        }}
      />
    );

    expect(host.textContent).toContain('Waited 2.50s');
    expect(host.textContent).toContain('Paused for UI');
    expect(host.textContent).toContain('Success');
    expect(host.textContent).toContain('true');

    await cleanup();
  });

  it('shows error state when the response failed', async () => {
    const { host, cleanup } = await renderResponse(
      <WaitResponse args={{ seconds: 4 }} isError={true} />
    );

    expect(host.textContent).toContain('Wait failed');
    expect(host.textContent).toContain('Waited');

    await cleanup();
  });
});