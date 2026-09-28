import type { ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import { describe, expect, it, jest } from '@jest/globals';

import { CustomToolRequest, hasRenderableCustomToolRequest } from './CustomToolRequest';

jest.mock('react', () =>
  jest.requireActual(
    require('node:path').resolve(__dirname, '../../../../../../../../node_modules/react')
  )
);

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (candidates: Array<string | undefined>) =>
    candidates.find((candidate): candidate is string => typeof candidate === 'string') ?? null,
}));

jest.mock('../../../../AnchoredDialog', () => ({
  AnchoredDialog: ({ children }: { children: any }) => <div>{children}</div>,
}));

jest.mock('../../../../shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (candidates: Array<string | undefined>) =>
    candidates.find((candidate): candidate is string => typeof candidate === 'string') ?? null,
  SecureImage: ({ src, alt }: { src: string; alt?: string }) => <img src={src} alt={alt ?? ''} />,
}));

jest.mock('../../../../shared/ExpandableSecureMedia', () => ({
  ExpandableSecureImage: ({ src, alt, dialogTitle }: { src: string; alt?: string; dialogTitle?: string }) => (
    <button type="button" title={dialogTitle}>
      <img src={src} alt={alt ?? ''} />
    </button>
  ),
}));

jest.mock('../../../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (selector: (state: any) => any) =>
    selector({
      streams: {
        'session-view-1': {
          'stream-1': {
            streamId: 'stream-1',
            kind: 'desktop',
          },
        },
      },
    }),
}));

jest.mock('../../../utils/toolPreview', () => ({
  resolveToolPreviewFrame: jest.fn(() => ({
    stream: null,
    frame: {
      type: 'visual',
      path: '/session-assets/agent/session/view-preview.png',
      timestamp: Date.now(),
    },
    streamId: 'stream-1',
    streamIcon: null,
    metadataLabel: 'Current view',
  })),
}));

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
  it('previews a Sheets image target and visibility without exposing the local path', async () => {
    const imagePath = '/Users/admin/private/evidence/arizona.png';
    const args = {
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_google_sheets',
      payload: {
        action: 'insert_image_in_cell',
        body: { sheetName: 'Evidence Audit', cell: 'E2', imagePath },
      },
    };
    expect(hasRenderableCustomToolRequest(args)).toBe(true);
    const { host, cleanup } = await renderRequest(<CustomToolRequest args={args} />);
    expect(host.textContent).toContain('Evidence Audit!E2');
    expect(host.textContent).toContain('Use workbook import');
    expect(host.textContent).not.toContain(imagePath);
    expect(host.querySelector('img')?.getAttribute('src')).toBe(imagePath);
    await cleanup();
  });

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
          previewPayload: {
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
          previewPayload: {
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
          previewPayload: {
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
          previewPayload: {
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

  it('renders inline image previews from explicit preview metadata and opens preview dialog on click', async () => {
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
          previewPayload: {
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
    const inlinePreviewButton = host.querySelector('button[title*="sample-photo.jpeg"]');
    expect(inlinePreviewButton).not.toBeNull();
    if (!inlinePreviewButton) {
      await cleanup();
      throw new Error('Expected an inline image preview button for sample-photo.jpeg');
    }

    await act(async () => {
      inlinePreviewButton.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(host.querySelector('img')).not.toBeNull();

    await cleanup();
  });

  it('renders a primary image preview inline instead of only as an attachment pill', async () => {
    const { host, cleanup } = await renderRequest(
      <CustomToolRequest
        args={{
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_meridian',
          payload: {
            action: 'view',
            windowId: '978',
          },
        }}
        _meta={{
          previewPayload: {
            action: 'view',
            previewMode: 'message',
            message: 'Current Meridian window preview',
            toolDisplayName: 'Meridian',
            asset: {
              kind: 'image',
              url: '/session-assets/agent/session/meridian-window.png',
              label: 'meridian-window.png',
            },
          },
        }}
      />
    );

    const inlinePreview = host.querySelector('button img[src*="meridian-window.png"]');
    expect(inlinePreview).not.toBeNull();
    expect(host.textContent).toContain('Current Meridian window preview');
    expect(host.textContent).not.toContain('Asset:');

    await cleanup();
  });

  it('does not render action-only value fields as a message preview', async () => {
    const { host, cleanup } = await renderRequest(
      <CustomToolRequest
        args={{
          action: 'invoke',
          x_aglit_tool_name: 'custom_web_meridian',
          payload: {
            action: 'view',
            windowId: '978',
          },
        }}
        _meta={{
          previewPayload: {
            action: 'view',
            previewMode: 'none',
            fields: [
              {
                name: 'action',
                type: 'value',
                value: 'view',
                label: 'Action',
              },
              {
                name: 'windowId',
                type: 'value',
                value: '978',
                label: 'Window',
              },
            ],
          },
        }}
      />
    );

    expect(host.textContent).not.toContain('Message:');
    expect(host.textContent).not.toContain('view');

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
      previewPayload: {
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

  it('renders a fallback image preview for view requests without explicit preview assets', async () => {
    const args = {
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_meridian',
      payload: {
        action: 'view',
        windowId: 'meridian-main',
      },
    } as const;
    const meta = {
      resolvedToolId: 'custom_web_meridian',
      sessionId: 'session-view-1',
    } as const;

    expect(hasRenderableCustomToolRequest(args as unknown as Record<string, unknown>, meta)).toBe(
      true
    );

    const { host, cleanup } = await renderRequest(<CustomToolRequest args={args} _meta={meta} />);

    expect(host.querySelector('button[title*="Current view"] img')).not.toBeNull();

    await cleanup();
  });
});
