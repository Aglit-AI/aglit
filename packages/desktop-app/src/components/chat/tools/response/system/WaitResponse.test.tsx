import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it } from '@jest/globals';

import { WaitResponse } from './WaitResponse';

const renderResponse = (element: ReactElement) => renderToStaticMarkup(element);

describe('WaitResponse', () => {
  it('uses typed metadata when available', async () => {
    const markup = renderResponse(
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

    expect(markup).toContain('Waited 2.5s');
  });

  it('shows error state when the response failed', async () => {
    const markup = renderResponse(
      <WaitResponse args={{ seconds: 4 }} isError={true} />
    );

    expect(markup).toContain('Wait did not complete');
    expect(markup).not.toContain('Waited');
  });

  it('shows a non-terminal waiting state when completion metadata is unavailable', async () => {
    const markup = renderResponse(<WaitResponse args={{ seconds: 4 }} />);

    expect(markup).toContain('Waiting 4.0s');
    expect(markup).not.toContain('Wait did not complete');
  });
});
