jest.mock('../../../api/runtime-api', () => ({
  runtimeAPI: {},
}));

import fs from 'fs';

import {
  filterPublicStreamsForSession,
  mergeLiveStreamsWithRetainedVisuals,
} from './useChatDialogLiveStreamsView';

describe('filterPublicStreamsForSession', () => {
  it('keeps retained public stream frames scoped to the selected session', () => {
    const currentSessionStream = {
      streamId: 'display-1',
      sessionId: 'session-current',
    } as any;
    const sharedSessionlessStream = {
      streamId: 'display-shared',
    } as any;
    const stalePreviousSessionStream = {
      streamId: 'display-previous',
      sessionId: 'session-previous',
    } as any;

    expect(
      filterPublicStreamsForSession(
        [stalePreviousSessionStream, currentSessionStream, sharedSessionlessStream],
        'session-current'
      ).map(stream => stream.streamId)
    ).toEqual(['display-1']);
  });

  it('keeps the stream-only desktop through a new-chat send handoff', () => {
    const streamOnlyDesktop = {
      streamId: 'display-1',
      sessionId: 'stream-only-ws-device-agent',
      appId: 'desktop',
    } as any;

    expect(
      filterPublicStreamsForSession(
        [streamOnlyDesktop],
        'chat-session-1',
        'stream-only-ws-device-agent'
      ).map(stream => stream.streamId)
    ).toEqual(['display-1']);
  });

  it('keeps sessionless streams only before the scoped session resolves', () => {
    const sessionlessStream = {
      streamId: 'display-shared',
    } as any;

    expect(
      filterPublicStreamsForSession([sessionlessStream], null).map(stream => stream.streamId)
    ).toEqual(['display-shared']);
  });
});

describe('mergeLiveStreamsWithRetainedVisuals', () => {
  const runningDesktopStream = {
    streamId: 'display-1',
    sessionId: 'session-current',
    appId: 'desktop',
    type: 'desktop',
    status: 'running',
    frames: [{ type: 'visual', path: 'desktop-frame.jpg', timestamp: 1 }],
  } as any;

  it('keeps the mounted desktop stream across an empty message-send rollover', () => {
    expect(mergeLiveStreamsWithRetainedVisuals([], [runningDesktopStream], true)).toEqual([
      runningDesktopStream,
    ]);
  });

  it('prefers the retained running stream over a transient ended snapshot', () => {
    const transientEndedStream = { ...runningDesktopStream, status: 'ended', frames: [] };

    expect(
      mergeLiveStreamsWithRetainedVisuals([transientEndedStream], [runningDesktopStream], true)
    ).toEqual([runningDesktopStream]);
  });

  it('allows the desktop stream to close after the session actually ends', () => {
    expect(mergeLiveStreamsWithRetainedVisuals([], [runningDesktopStream], false)).toEqual([]);
  });
});

describe('browser stream identity', () => {
  it('consolidates navigation snapshots by stable tab id before URL', () => {
    const source = fs.readFileSync(require.resolve('./useChatDialogLiveStreamsView'), 'utf8');
    const tabIdentityIndex = source.indexOf('const tabKey = resolveTabIdentity(stream);');
    const urlIdentityIndex = source.indexOf(
      'const browserUrlKey = resolveBrowserUrlIdentity(stream);'
    );

    expect(tabIdentityIndex).toBeGreaterThan(-1);
    expect(urlIdentityIndex).toBeGreaterThan(tabIdentityIndex);
  });
});

it('includes only authenticated participant sessions in the shared stream rail', () => {
  const streams = ['manager', 'employee', 'unrelated'].map(
    sessionId => ({ sessionId, streamId: 'display-1' }) as any
  );
  expect(
    filterPublicStreamsForSession(streams, 'manager', null, ['employee']).map(
      stream => stream.sessionId
    )
  ).toEqual(['manager', 'employee']);
});
