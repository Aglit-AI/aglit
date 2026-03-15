import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../../../../../utils/sessionAssetUtils', () => ({
  resolveSessionAssetSrc: (candidates: Array<string | undefined>) =>
    candidates.find((candidate): candidate is string => typeof candidate === 'string') ?? null,
}));

import { CustomToolRequest } from './CustomToolRequest';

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

describe('CustomToolRequest', () => {
  it('shows message preview for send_message preview metadata', async () => {
    const { host, cleanup } = await renderRequest(
      <CustomToolRequest
        args={{
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_chatgpt',
          payload: {
            action: 'send_message',
            message: 'Hidden fallback message',
            conversationId: 'c-123',
          },
        }}
        _meta={{
          preview: {
            action: 'send_message',
            actionLabel: 'Send Message',
            previewMode: 'message',
            message: 'Real outgoing message preview',
            toolDisplayName: 'ChatGPT',
          },
        }}
      />
    );

    expect(host.textContent).toContain('ChatGPT: Send Message');
    expect(host.textContent).toContain('Message:');
    expect(host.textContent).toContain('Real outgoing message preview');
    expect(host.textContent).not.toContain('Parameters:');

    await cleanup();
  });

  it('suppresses parameter preview for get_history preview metadata', async () => {
    const { host, cleanup } = await renderRequest(
      <CustomToolRequest
        args={{
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_chatgpt',
          payload: {
            action: 'get_history',
            conversationId: 'thread-999',
          },
        }}
        _meta={{
          preview: {
            action: 'get_history',
            actionLabel: 'Get History',
            previewMode: 'none',
            toolDisplayName: 'ChatGPT',
          },
        }}
      />
    );

    expect(host.textContent).toContain('ChatGPT: Get History');
    expect(host.textContent).not.toContain('Parameters:');
    expect(host.textContent).not.toContain('conversationId');

    await cleanup();
  });

  it('falls back to parameter preview when no preview metadata is provided', async () => {
    const { host, cleanup } = await renderRequest(
      <CustomToolRequest
        args={{
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_cnn',
          payload: {
            action: 'search',
            query: 'latest climate update',
            region: 'us',
          },
        }}
      />
    );

    expect(host.textContent).toContain('CNN: Search');
    expect(host.textContent).toContain('Parameters:');
    expect(host.textContent).toContain('query:');
    expect(host.textContent).toContain('latest climate update');

    await cleanup();
  });
});
