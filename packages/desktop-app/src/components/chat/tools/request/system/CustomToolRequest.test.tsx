import path from 'node:path';

import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

const mockRootReactPath = path.resolve(__dirname, '../../../../../../../../node_modules/react');
jest.mock('react', () => jest.requireActual(mockRootReactPath));

jest.mock('../../../../../utils/sessionAssetUtils', () => ({
  resolveSessionAssetSrc: (candidates: Array<string | undefined>) =>
    candidates.find((candidate): candidate is string => typeof candidate === 'string') ?? null,
}));

import { CustomToolRequest, hasRenderableCustomToolRequest } from './CustomToolRequest';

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

    expect(host.textContent).not.toContain('ChatGPT: Send Message');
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

    expect(host.textContent).not.toContain('ChatGPT: Get History');
    expect(host.textContent).not.toContain('Parameters:');
    expect(host.textContent).not.toContain('conversationId');

    await cleanup();
  });

  it('does not infer parameter preview when no preview metadata is provided', async () => {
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

    expect(host.textContent).not.toContain('Parameters:');
    expect(host.textContent).not.toContain('latest climate update');

    await cleanup();
  });

  it('renders preview asset links from preview metadata', async () => {
    const { host, cleanup } = await renderRequest(
      <CustomToolRequest
        args={{
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_gemini',
          payload: {
            action: 'send_message',
          },
        }}
        _meta={{
          preview: {
            action: 'send_message',
            previewMode: 'message',
            text: 'Draft ready to send',
            asset: {
              kind: 'file',
              url: '/tmp/sample-asset.txt',
              label: 'sample-asset.txt',
            },
            toolDisplayName: 'Gemini',
          },
        }}
      />
    );

    expect(host.textContent).toContain('Draft ready to send');
    expect(host.textContent).toContain('Asset:');
    expect(host.textContent).toContain('sample-asset.txt');

    await cleanup();
  });

  it('uses resolved custom tool id from metadata when x_aglit_tool_name is missing', async () => {
    const { host, cleanup } = await renderRequest(
      <CustomToolRequest
        args={{
          action: 'send_message',
          message: 'Ping from direct custom tool',
        }}
        _meta={{
          resolvedToolId: 'custom_web_chatgpt',
          preview: {
            action: 'send_message',
            previewMode: 'message',
            message: 'Ping from direct custom tool',
          },
        }}
      />
    );

    expect(host.textContent).not.toContain('Chatgpt');
    expect(host.textContent).toContain('Ping from direct custom tool');

    await cleanup();
  });

  it('renders asset pills from explicit preview metadata and opens preview dialog on click', async () => {
    const { host, cleanup } = await renderRequest(
      <CustomToolRequest
        args={{
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_chatgpt',
          payload: {
            action: 'send_message',
            prompt: 'Use attached image',
          },
        }}
        _meta={{
          preview: {
            action: 'send_message',
            previewMode: 'message',
            message: 'Use attached image',
            toolDisplayName: 'ChatGPT',
            asset: {
              kind: 'image',
              url: '/session-assets/agent/session/file-reads/sample-photo.jpeg',
              label: 'sample-photo.jpeg',
            },
          },
        }}
      />
    );

    expect(host.textContent).toContain('Use attached image');
    expect(host.textContent).toContain('sample-photo.jpeg');

    const pill = host.querySelector('[role="button"][title*="sample-photo.jpeg"]');
    expect(pill).not.toBeNull();
    if (!pill) {
      await cleanup();
      throw new Error('Expected an attachment pill for sample-photo.jpeg');
    }

    await act(async () => {
      pill.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(host.querySelector('img')).not.toBeNull();

    await cleanup();
  });

  it('does not render request content when explicit preview has no visible fields', async () => {
    const args = {
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_youtube',
      payload: {
        action: 'search',
        query: 'agentic ai',
      },
    } as const;
    const meta = {
      preview: {
        action: 'search',
        previewMode: 'none',
        toolDisplayName: 'YouTube',
      },
    } as const;

    expect(hasRenderableCustomToolRequest(args as unknown as Record<string, unknown>, meta)).toBe(
      false
    );

    const { host, cleanup } = await renderRequest(<CustomToolRequest args={args} _meta={meta} />);

    expect((host.textContent ?? '').trim()).toBe('');

    await cleanup();
  });
});
