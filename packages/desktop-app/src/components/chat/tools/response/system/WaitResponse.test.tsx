import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.node';

import { describe, expect, it, jest } from '@jest/globals';

import { WaitResponse } from './WaitResponse';

jest.mock('../../../live-stream/ToolLiveStreamPreview', () => ({
  ToolLiveStreamPreview: () => null,
}));

const renderResponse = (element: ReactElement) => renderToStaticMarkup(element);

describe('WaitResponse', () => {
  it('recovers only the safe backend summary from a compact MCP envelope', () => {
    const markup = renderResponse(
      <WaitResponse
        args={{ action: 'wait' }}
        result={{
          content: [
            {
              type: 'text',
              text: 'Wait finished\nThe action has finished and its result is ready.\n\n[SYSTEM HINT] private coordination',
            },
          ],
          structuredContent: { target: { windowId: 'system' } },
        }}
      />
    );
    expect(markup).toContain('Wait finished');
    expect(markup).toContain('The action has finished and its result is ready.');
    expect(markup).not.toContain('private coordination');
  });
  it('shows backend mailbox presentation without provider instructions', () => {
    const markup = renderResponse(
      <WaitResponse
        args={{ seconds: 1 }}
        result={{ content: [{ type: 'text', text: '[SYSTEM HINT] private coordination' }] }}
        _meta={{
          result: {
            interruptedByUserMessage: true,
            statusLabel: 'New message received',
            statusDetail: 'The wait ended early so the assistant can respond.',
          },
        }}
      />
    );
    expect(markup).toContain('New message received');
    expect(markup).toContain('The wait ended early so the assistant can respond.');
    expect(markup).not.toContain('private coordination');
    expect(markup).not.toContain('Continuing');
  });

  it('keeps the backend summary after compact history drops metadata', () => {
    const markup = renderResponse(
      <WaitResponse
        args={{ seconds: 1 }}
        result={
          'New message received\nThe wait ended early so the assistant can respond.\n\n[SYSTEM HINT] private coordination'
        }
        _meta={{ displayName: 'System', isExecuting: false }}
      />
    );
    expect(markup).toContain('New message received');
    expect(markup).toContain('The wait ended early so the assistant can respond.');
    expect(markup).not.toContain('private coordination');
    expect(markup).not.toContain('System');
  });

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
