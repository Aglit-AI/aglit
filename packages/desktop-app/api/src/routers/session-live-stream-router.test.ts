import 'reflect-metadata';

import express from 'express';

import type { LiveStream } from '@aglit-ai/types';

jest.mock('mime', () => ({
  define: () => undefined,
  getType: (type: string) => {
    if (!type) {
      return 'application/octet-stream';
    }
    if (type.includes('/')) {
      return type;
    }
    if (type === 'json') {
      return 'application/json';
    }
    if (type === 'form' || type === 'urlencoded' || type === 'form-data') {
      return 'application/x-www-form-urlencoded';
    }
    return 'application/octet-stream';
  },
  getExtension: () => null,
}));

const request = require('supertest') as any;

const { createSessionLiveStreamRouter } = require('./session-live-stream-router') as {
  createSessionLiveStreamRouter: typeof import('./session-live-stream-router').createSessionLiveStreamRouter;
};

describe('session-live-stream-router fanout', () => {
  const previousCacheMs = process.env.AGLIT_STREAM_FANOUT_CACHE_MS;
  const previousPressureCacheMs = process.env.AGLIT_STREAM_FANOUT_PRESSURE_CACHE_MS;
  const previousDisableFanout = process.env.AGLIT_DISABLE_STREAM_FANOUT;

  afterEach(() => {
    if (previousCacheMs === undefined) {
      delete process.env.AGLIT_STREAM_FANOUT_CACHE_MS;
    } else {
      process.env.AGLIT_STREAM_FANOUT_CACHE_MS = previousCacheMs;
    }
    if (previousPressureCacheMs === undefined) {
      delete process.env.AGLIT_STREAM_FANOUT_PRESSURE_CACHE_MS;
    } else {
      process.env.AGLIT_STREAM_FANOUT_PRESSURE_CACHE_MS = previousPressureCacheMs;
    }
    if (previousDisableFanout === undefined) {
      delete process.env.AGLIT_DISABLE_STREAM_FANOUT;
    } else {
      process.env.AGLIT_DISABLE_STREAM_FANOUT = previousDisableFanout;
    }
    jest.restoreAllMocks();
  });

  it('fans out concurrent state reads through one snapshot hydration', async () => {
    process.env.AGLIT_STREAM_FANOUT_CACHE_MS = '5000';
    process.env.AGLIT_STREAM_FANOUT_PRESSURE_CACHE_MS = '5000';
    delete process.env.AGLIT_DISABLE_STREAM_FANOUT;

    const event: LiveStream = {
      streamId: 'desktop-stream',
      sessionId: 'session-fanout-test',
      agentId: 'agent-fanout-test',
      appId: 'desktop',
      appName: 'Desktop',
      status: 'running',
      timestamp: 100,
      updatedAt: 100,
      frames: [
        {
          type: 'visual',
          path: '/session-assets/sessions/session-fanout-test/live-streams/desktop-stream/frames/frame-1.png',
          timestamp: 100,
        },
      ] as LiveStream['frames'],
    };

    const loadEvents = jest.fn(() => [event]);
    const loadStateWithFrames = jest.fn(() => ({
      'desktop-stream': {
        ...event,
        frames: [
          {
            type: 'visual',
            path: '/session-assets/sessions/session-fanout-test/live-streams/desktop-stream/frames/frame-2.png',
            timestamp: 200,
          },
        ],
        updatedAt: 200,
      },
    }));

    const app = express();
    app.use(
      '/session-live-streams',
      createSessionLiveStreamRouter(
        {
          liveStreamEventStore: { loadEvents } as any,
          liveStreamStateService: { loadStateWithFrames } as any,
        },
        {
          prefix: 'session-live-streams',
          mode: 'rest',
          vmProxyDefault: false,
        }
      )
    );

    const [first, second] = await Promise.all([
      request(app)
        .get('/session-live-streams/sessions/session-fanout-test')
        .query({ agentId: 'agent-fanout-test' }),
      request(app)
        .get('/session-live-streams/sessions/session-fanout-test')
        .query({ agentId: 'agent-fanout-test' }),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(loadEvents).toHaveBeenCalledTimes(1);
    expect(loadStateWithFrames).toHaveBeenCalledTimes(1);
    expect(first.body.snapshots['desktop-stream'].frames[0].path).toContain('frame-2.png');
    expect(second.body.snapshots).toEqual(first.body.snapshots);
  });
});
