import { beforeEach, describe, expect, it } from '@jest/globals';

import {
  deriveStreamTargetHints,
  findStreamForToolPreview,
  getLatestVisualPath,
  useLiveStreamStore,
} from './liveStreamStore';

const makeBrowserStream = (
  streamId: string,
  tabId: string,
  appId = 'com.google.Chrome',
  options?: { includeTabId?: boolean }
) =>
  ({
    streamId,
    appId,
    appName: 'Google Chrome',
    appIcon: null,
    windowId: tabId,
    tabId: options?.includeTabId === false ? undefined : tabId,
    tabName: `Tab ${tabId}`,
    windowName: `Window ${tabId}`,
    sessionId: 'chat-session-1',
    agentId: 'agent-1',
    type: 'browser',
    status: 'running',
    frames: [
      {
        type: 'visual',
        path: `/tmp/frame-${tabId}.png`,
        timestamp: Date.now(),
      },
    ],
    annotations: [],
    timestamp: Date.now(),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }) as any;

const makeDesktopStream = (streamId: string) =>
  ({
    streamId,
    appId: 'desktop',
    appName: 'Desktop',
    appIcon: null,
    windowId: streamId,
    windowName: streamId,
    sessionId: 'chat-session-1',
    agentId: 'agent-1',
    type: 'desktop',
    status: 'running',
    frames: [
      {
        type: 'visual',
        path: `/tmp/${streamId}.png`,
        timestamp: Date.now(),
      },
    ],
    annotations: [],
    timestamp: Date.now(),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }) as any;

describe('liveStreamStore stream targeting', () => {
  it('preserves the assigned phone across stream activity updates', () => {
    const store = useLiveStreamStore.getState();
    const initial = { ...makeDesktopStream('device:phone'), registeredDeviceId: 'phone' };
    store.ingestEvent('chat-session-1', initial);
    store.ingestEvent('chat-session-1', { ...initial, registeredDeviceId: undefined, timestamp: initial.timestamp + 1 });
    expect(useLiveStreamStore.getState().getStream('chat-session-1', 'device:phone')?.registeredDeviceId).toBe('phone');
  });

  beforeEach(() => {
    useLiveStreamStore.getState().clearAll();
  });

  it('derives and normalizes tabId/windowId hints', () => {
    const hints = deriveStreamTargetHints({
      appId: 'com.google.Chrome',
      tabId: 644920543,
      windowId: '644920543',
    });

    expect(hints.appId).toBe('com.google.Chrome');
    expect(hints.tabId).toBe('644920543');
    expect(hints.windowId).toBe('644920543');
  });

  it('matches browser preview stream by tabId when multiple chrome streams exist', () => {
    const streams = [makeBrowserStream('101', '101'), makeBrowserStream('202', '202')];
    const hints = deriveStreamTargetHints({
      appId: 'com.google.Chrome',
      tabId: 202,
    });

    const match = findStreamForToolPreview('p1_browser', streams, hints);
    expect(match?.streamId).toBe('202');
  });

  it('matches browser preview stream by tabId when stream only has windowId identity', () => {
    const streams = [
      makeBrowserStream('101', '101', 'com.google.Chrome', { includeTabId: false }),
      makeBrowserStream('202', '202', 'com.google.Chrome', { includeTabId: false }),
    ];
    const hints = deriveStreamTargetHints({
      appId: 'com.google.Chrome',
      tabId: 202,
    });

    const match = findStreamForToolPreview('p1_browser', streams, hints);
    expect(match?.streamId).toBe('202');
  });

  it('matches browser preview stream for custom web tools by tabId even when appId is a site id', () => {
    const streams = [makeBrowserStream('101', '101'), makeBrowserStream('202', '202')];
    const hints = deriveStreamTargetHints({
      appId: 'chatgpt',
      tabId: '202',
    });

    const match = findStreamForToolPreview('custom_web_chatgpt', streams, hints);
    expect(match?.streamId).toBe('202');
  });

  it('matches p1_browser preview stream by windowId when appId hint is not browser-like', () => {
    const streams = [makeBrowserStream('101', '101'), makeBrowserStream('202', '202')];
    const hints = deriveStreamTargetHints({
      appId: 'chatgpt',
      windowId: '101',
    });

    const match = findStreamForToolPreview('p1_browser', streams, hints);
    expect(match?.streamId).toBe('101');
  });

  it('does not match by app id alone when window/tab identity is missing', () => {
    const streams = [makeBrowserStream('101', '101')];
    const hints = deriveStreamTargetHints({
      appId: 'com.google.Chrome',
    });

    const match = findStreamForToolPreview('p1_browser', streams, hints);
    expect(match).toBeNull();
  });

  it('does not fall back to an unrelated visual stream for non-visual tools without hints', () => {
    const streams = [makeBrowserStream('101', '101')];

    const match = findStreamForToolPreview('p1_memory', streams, {});
    expect(match).toBeNull();
  });

  it('does not match browser streams for custom web tools when tab/window identity is missing', () => {
    const streams = [makeBrowserStream('101', '101')];
    const hints = deriveStreamTargetHints({
      appId: 'chatgpt',
    });

    const match = findStreamForToolPreview('custom_web_chatgpt', streams, hints);
    expect(match).toBeNull();
  });

  it('does not fall back to the whole desktop stream for custom desktop app tools', () => {
    const streams = [makeDesktopStream('display-1')];
    const hints = deriveStreamTargetHints({
      appId: 'com.meridian.desktop',
      windowId: '978',
    });

    const match = findStreamForToolPreview('custom_web_meridian', streams, hints);
    expect(match).toBeNull();
  });

  it('updates stale desktop stream labels from incoming desktop identity', () => {
    const sessionId = 'chat-session-1';
    const staleStream = {
      ...makeDesktopStream('desktop-stream-1'),
      appName: 'Dev Box',
      windowName: 'Dev Box',
    };
    const incomingDesktopStream = {
      ...makeDesktopStream('desktop-stream-1'),
      appName: 'Desktop',
      windowName: 'Desktop',
      timestamp: staleStream.timestamp + 1,
      updatedAt: staleStream.updatedAt + 1,
    };

    useLiveStreamStore.getState().ingestEvent(sessionId, staleStream);
    useLiveStreamStore.getState().ingestEvent(sessionId, incomingDesktopStream);

    const stream = useLiveStreamStore.getState().getStream(sessionId, 'desktop-stream-1');
    expect(stream?.appName).toBe('Desktop');
    expect(stream?.windowName).toBe('Desktop');
  });

  it('preserves stream presentation metadata when later frame updates omit it', () => {
    const sessionId = 'chat-session-1';
    const initialStream = {
      ...makeDesktopStream('desktop-stream-1'),
      displayName: 'Main Display',
      alias: 'primary-display',
    };
    const frameOnlyUpdate = {
      ...makeDesktopStream('desktop-stream-1'),
      frames: [
        {
          type: 'visual',
          path: '/tmp/desktop-stream-1-later.png',
          timestamp: initialStream.timestamp + 1,
        },
      ],
      timestamp: initialStream.timestamp + 1,
      updatedAt: initialStream.updatedAt + 1,
    };
    delete (frameOnlyUpdate as { displayName?: string }).displayName;
    delete (frameOnlyUpdate as { alias?: string }).alias;

    useLiveStreamStore.getState().ingestEvent(sessionId, initialStream);
    useLiveStreamStore.getState().ingestEvent(sessionId, frameOnlyUpdate);

    const stream = useLiveStreamStore.getState().getStream(sessionId, 'desktop-stream-1');
    expect(stream?.displayName).toBe('Main Display');
    expect(stream?.alias).toBe('primary-display');
    expect(stream?.frames?.map(frame => (frame as any).path)).toContain(
      '/tmp/desktop-stream-1-later.png'
    );
  });

  it('ignores duplicate placeholder updates that only refresh timestamps', () => {
    const sessionId = 'chat-session-1';
    const initialStream = {
      ...makeDesktopStream('display-1'),
      frames: [],
      timestamp: 1000,
      createdAt: 1000,
      updatedAt: 1000,
    };
    const duplicatePlaceholder = {
      ...initialStream,
      timestamp: 2000,
      createdAt: 2000,
      updatedAt: 2000,
    };

    const updates: unknown[] = [];
    const unsubscribe = useLiveStreamStore.subscribe(state => {
      updates.push(state.streams[sessionId]?.['display-1']);
    });

    useLiveStreamStore.getState().updateStream(sessionId, initialStream);
    useLiveStreamStore.getState().updateStream(sessionId, duplicatePlaceholder);
    unsubscribe();

    const stream = useLiveStreamStore.getState().getStream(sessionId, 'display-1');
    expect(updates).toHaveLength(1);
    expect(stream?.timestamp).toBe(1000);
    expect(stream?.updatedAt).toBe(1000);
    expect(stream?.createdAt).toBe(1000);
  });

  it('returns session asset URIs for visual frames without paths', () => {
    const stream = {
      ...makeDesktopStream('desktop-stream-asset'),
      frames: [
        {
          type: 'visual',
          path: '',
          sessionAssetUri: 'aglit-session-asset://frames/latest.webp',
          timestamp: Date.now(),
        },
      ],
    } as any;

    expect(getLatestVisualPath(stream)).toBe('aglit-session-asset://frames/latest.webp');
  });
});
