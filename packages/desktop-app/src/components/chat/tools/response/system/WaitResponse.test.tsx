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

  it('uses persisted response metadata when execution metadata is unavailable', () => {
    const markup = renderResponse(
      <WaitResponse
        args={{ seconds: 15 }}
        result={{
          _meta: {
            result: {
              requestedSeconds: 15,
              effectiveSeconds: 15,
              actualSeconds: 15.04,
            },
          },
        }}
      />
    );

    expect(markup).toContain('Waited 15.0s');
    expect(markup).not.toContain('Waiting 15.0s');
  });

  it('renders tool-execution wait completion metadata as completed', () => {
    const markup = renderResponse(
      <WaitResponse
        args={{ tool_execution_id: 'tool-1' }}
        _meta={{ result: { waitedSeconds: 1.25, isExecuting: false } }}
      />
    );

    expect(markup).toContain('Waited 1.3s');
    expect(markup).not.toContain('Still waiting');
  });

  it('keeps recoverable tool-execution timeouts in a waiting state', () => {
    const markup = renderResponse(
      <WaitResponse
        args={{ tool_execution_id: 'tool-1' }}
        _meta={{ result: { timedOut: true, isExecuting: true } }}
      />
    );

    expect(markup).toContain('Still waiting');
    expect(markup).not.toContain('Wait did not complete');
  });

  it('shows error state when the response failed', async () => {
    const markup = renderResponse(<WaitResponse args={{ seconds: 4 }} isError={true} />);

    expect(markup).toContain('Wait did not complete');
    expect(markup).not.toContain('Waited');
  });

  it('shows a non-terminal waiting state when completion metadata is unavailable', async () => {
    const markup = renderResponse(<WaitResponse args={{ seconds: 4 }} />);

    expect(markup).toContain('Waiting 4.0s');
    expect(markup).not.toContain('Wait did not complete');
  });
});
