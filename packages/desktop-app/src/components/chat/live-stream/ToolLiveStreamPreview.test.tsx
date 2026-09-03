import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import type { LiveStream } from '@aglit-ai/types';

import { TimelineToolPreviewProvider } from '../tool-previews/TimelineToolPreviewContext';
import { ToolLiveStreamPreview } from './ToolLiveStreamPreview';
import { selectBestToolLiveStreamPreviewStream } from './toolLiveStreamPreviewSelection';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string) => key,
  }),
}));

jest.mock('../../shared/SecureMedia', () => ({
  SecureImage: ({ assetId: _assetId, ...props }: any) =>
    require('react').createElement('img', props),
  fetchTextWithSignedHeaders: jest.fn(async () => ''),
}));

jest.mock('./TerminalStreamView', () => ({
  TerminalStreamView: ({
    content,
    title,
  }: {
    content: string;
    title?: string;
  }) => (
    <div data-testid="terminal-compact-preview-content" data-terminal-header-title={title}>
      {content}
    </div>
  ),
}));

const renderPreview = async (element: ReactElement) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);

  flushSync(() => {
    root.render(element);
  });

  return {
    host,
    cleanup: async () => {
      flushSync(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

const makeStream = (overrides: Partial<LiveStream>): LiveStream =>
  ({
    streamId: 'shared-stream',
    appId: 'com.google.Chrome',
    appName: 'Chrome',
    windowId: '100',
    windowName: 'Window',
    status: 'ended',
    timestamp: 0,
    updatedAt: 0,
    createdAt: 0,
    frames: [],
    annotations: [],
    ...overrides,
  }) as LiveStream;

describe('selectBestToolLiveStreamPreviewStream', () => {
  it('prefers a stream with a real visual frame over a newer running stream with no frames', () => {
    const selected = selectBestToolLiveStreamPreviewStream(
      {
        older: {
          'shared-stream': makeStream({
            sessionId: 'older',
            updatedAt: 100,
            frames: [
              {
                type: 'visual',
                path: '/session-assets/agent/session/frame-100.png',
                timestamp: 100,
              },
            ],
          }),
        },
        newer: {
          'shared-stream': makeStream({
            sessionId: 'newer',
            status: 'running',
            updatedAt: 200,
            frames: [],
          }),
        },
      },
      'shared-stream'
    );

    expect(selected?.sessionId).toBe('older');
  });

  it('keeps the exact preferred-session match when one is provided', () => {
    const selected = selectBestToolLiveStreamPreviewStream(
      {
        older: {
          'shared-stream': makeStream({
            sessionId: 'older',
            updatedAt: 100,
            frames: [
              {
                type: 'visual',
                path: '/session-assets/agent/session/frame-100.png',
                timestamp: 100,
              },
            ],
          }),
        },
        newer: {
          'shared-stream': makeStream({
            sessionId: 'newer',
            status: 'running',
            updatedAt: 200,
            frames: [],
          }),
        },
      },
      'shared-stream',
      'newer'
    );

    expect(selected?.sessionId).toBe('newer');
  });

  it('renders an iPhone empty preview with the device label before generic empty text', async () => {
    const { host, cleanup } = await renderPreview(
      <ToolLiveStreamPreview
        streamLabel="Allen's iPhone"
        streamSubLabel="USB device"
        emptyLabel="Waiting for live stream frame..."
      />
    );

    expect(host.textContent).toContain("Allen's iPhone");
    expect(host.textContent).toContain('USB device');
    expect(host.textContent).not.toContain('Waiting for live stream frame...');
    expect(host.querySelector('svg')).not.toBeNull();

    await cleanup();
  });

  it('uses the action label and compact frame without repeating the reason in a timeline', async () => {
    const { host, cleanup } = await renderPreview(
      <TimelineToolPreviewProvider>
        <ToolLiveStreamPreview
          title="Terminal"
          actionLabel="Open terminal"
          reason="Open a terminal for validation"
          streamLabel="zsh"
        />
      </TimelineToolPreviewProvider>
    );

    expect(host.textContent).not.toContain('Terminal · zsh');
    expect(host.textContent).not.toContain('Open a terminal for validation');
    expect(host.querySelector('.h-\\[120px\\]')).not.toBeNull();

    await cleanup();
  });

  it('prefers terminal type output over a stale visual snapshot frame', async () => {
    const { host, cleanup } = await renderPreview(
      <ToolLiveStreamPreview
        title="Terminal"
        streamId="typed-terminal"
        terminalSessionId="typed-terminal"
        terminalContent={'echo TYPE_PREVIEW_OK\nTYPE_PREVIEW_OK'}
        fallbackFrame={{
          type: 'visual',
          path: '/session-assets/agent/session/blank-snapshot.png',
          timestamp: 1,
        }}
        resolveAssetUrl={path => path}
      />
    );

    expect(host.textContent).toContain('TYPE_PREVIEW_OK');
    expect(host.querySelector('img')).toBeNull();

    await cleanup();
  });
});
