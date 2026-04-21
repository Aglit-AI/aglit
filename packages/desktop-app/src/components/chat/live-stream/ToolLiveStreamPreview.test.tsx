import type { LiveStream } from '@aglit-ai/types';

import { selectBestToolLiveStreamPreviewStream } from './toolLiveStreamPreviewSelection';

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
});
