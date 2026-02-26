/// <reference types="jest" />
import type { LiveStream, VisualFrame } from '@aglit-ai/types';

let useLiveStreamStore: typeof import('./liveStreamStore').useLiveStreamStore;

const makeFrame = (timestamp: number, path: string): VisualFrame => ({
  type: 'visual',
  timestamp,
  path,
});

const makeStream = (overrides: Partial<LiveStream> = {}): LiveStream => ({
  streamId: 'stream-1',
  appId: 'desktop',
  appName: 'Desktop',
  appIcon: null,
  windowId: 'display:1',
  windowName: 'Display 1',
  timestamp: 100,
  status: 'running',
  frames: [makeFrame(100, '/frame-100.png')],
  annotations: [],
  sessionId: 'session-1',
  agentId: 'agent-1',
  ...overrides,
});

describe('liveStreamStore', () => {
  beforeAll(async () => {
    if (typeof globalThis.BroadcastChannel === 'undefined') {
      globalThis.BroadcastChannel = class BroadcastChannelMock {
        name: string;
        onmessage: ((event: MessageEvent) => void) | null = null;
        constructor(name: string) {
          this.name = name;
        }
        postMessage() {}
        close() {}
      } as typeof BroadcastChannel;
    }

    ({ useLiveStreamStore } = await import('./liveStreamStore'));
  });

  beforeEach(() => {
    useLiveStreamStore.getState().clearAll();
  });

  it('does not churn ended stream timestamps for identical snapshot rehydrates', () => {
    const sessionId = 'session-identical';
    const initial = makeStream({
      sessionId,
      status: 'ended',
      timestamp: 1000,
      updatedAt: 1000,
    });
    useLiveStreamStore.getState().updateStream(sessionId, initial, initial.agentId);
    const before = useLiveStreamStore.getState().streams[sessionId]?.[initial.streamId];
    expect(before).toBeTruthy();

    const identicalRehydrate = makeStream({
      ...initial,
      // Simulate hydration code-paths that recompute timestamp when snapshot timing is sparse.
      timestamp: 2000,
      updatedAt: undefined,
    });
    useLiveStreamStore.getState().updateStream(sessionId, identicalRehydrate, initial.agentId);

    const after = useLiveStreamStore.getState().streams[sessionId]?.[initial.streamId];
    expect(after).toBe(before);
    expect(after?.status).toBe('ended');
    expect(after?.timestamp).toBe(1000);
    expect(after?.updatedAt).toBe(1000);
  });

  it('ignores stale ended to running status flips with no new activity', () => {
    const sessionId = 'session-stale-flip';
    const initial = makeStream({
      sessionId,
      status: 'ended',
      timestamp: 1100,
      updatedAt: 1100,
    });
    useLiveStreamStore.getState().updateStream(sessionId, initial, initial.agentId);

    const staleRunning = makeStream({
      ...initial,
      status: 'running',
      timestamp: 2100,
      updatedAt: undefined,
      frames: [...(initial.frames ?? [])],
      annotations: [...(initial.annotations ?? [])],
    });
    useLiveStreamStore.getState().updateStream(sessionId, staleRunning, initial.agentId);

    const stream = useLiveStreamStore.getState().streams[sessionId]?.[initial.streamId];
    expect(stream?.status).toBe('ended');
    expect(stream?.frames?.length).toBe(1);
  });

  it('allows ended to running when new frames arrive', () => {
    const sessionId = 'session-resume';
    const initial = makeStream({
      sessionId,
      status: 'ended',
      timestamp: 1200,
      updatedAt: 1200,
    });
    useLiveStreamStore.getState().updateStream(sessionId, initial, initial.agentId);

    const resumed = makeStream({
      ...initial,
      status: 'running',
      timestamp: 2200,
      updatedAt: 2200,
      frames: [...(initial.frames ?? []), makeFrame(2200, '/frame-2200.png')],
    });
    useLiveStreamStore.getState().updateStream(sessionId, resumed, initial.agentId);

    const stream = useLiveStreamStore.getState().streams[sessionId]?.[initial.streamId];
    expect(stream?.status).toBe('running');
    expect(stream?.frames?.length).toBe(2);
    expect((stream?.frames?.[1] as VisualFrame).path).toBe('/frame-2200.png');
  });
});
