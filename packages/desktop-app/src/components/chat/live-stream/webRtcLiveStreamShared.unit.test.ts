jest.mock('../../../config/remote-runtime', () => ({
  hasRemoteWorkspaceContext: jest.fn(() => false),
  isPublicRemoteRuntime: jest.fn(() => false),
}));

import {
  compactMobileWebRtcIceServers,
  createWebRtcPeerConnectionConfiguration,
  isHardWebRtcPollingFailure,
  isStaleWebRtcSessionFailure,
  isTransientWebRtcFailure,
  isKeyboardCaptureEnterInputType,
  mapSpecialKeyFromKeyboardEvent,
  sdpHasIceCandidate,
  shouldKeepConnectedDesktopStaleWebRtcSession,
  shouldImmediatelyReconnectTerminalWebRtcPeer,
  shouldScheduleWebRtcPollingFailureReconnect,
  shouldTerminateWebRtcSessionAfterPollingFailure,
  waitForIceGatheringComplete,
} from './webRtcLiveStreamShared';

describe('compactMobileWebRtcIceServers', () => {
  it('preserves mobile TURN relay fallbacks and prioritizes TCP 443 before 5349', () => {
    const compacted = compactMobileWebRtcIceServers([
      { urls: ['stun:stun.cloudflare.com:3478'] },
      {
        urls: [
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turn:turn.cloudflare.com:3478?transport=tcp',
          'turns:turn.cloudflare.com:5349?transport=tcp',
          'turn:turn.cloudflare.com:80?transport=tcp',
          'turns:turn.cloudflare.com:443?transport=tcp',
        ],
        username: 'managed-user',
        credential: 'managed-secret',
      },
    ]);

    expect(compacted.map(server => server.urls)).toEqual([
      ['stun:stun.cloudflare.com:3478'],
      'turn:turn.cloudflare.com:3478?transport=udp',
      'turns:turn.cloudflare.com:443?transport=tcp',
      'turns:turn.cloudflare.com:5349?transport=tcp',
      'turn:turn.cloudflare.com:80?transport=tcp',
      'turn:turn.cloudflare.com:3478?transport=tcp',
    ]);
    expect(compacted.slice(1).every(server => server.username === 'managed-user')).toBe(true);
    expect(compacted.slice(1).every(server => server.credential === 'managed-secret')).toBe(true);
  });

  it('keeps the original list when no TURN server is present', () => {
    const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];

    expect(compactMobileWebRtcIceServers(iceServers)).toBe(iceServers);
  });
});

describe('createWebRtcPeerConnectionConfiguration', () => {
  it('uses relay-only candidate selection when TURN is available', () => {
    expect(
      createWebRtcPeerConnectionConfiguration([
        { urls: 'stun:stun.l.google.com:19302' },
        {
          urls: 'turns:turn.cloudflare.com:443?transport=tcp',
          username: 'managed-user',
          credential: 'managed-secret',
        },
      ])
    ).toMatchObject({ iceTransportPolicy: 'relay' });
  });

  it('keeps default ICE policy when only STUN is available', () => {
    expect(
      createWebRtcPeerConnectionConfiguration([{ urls: 'stun:stun.l.google.com:19302' }])
    ).not.toHaveProperty('iceTransportPolicy');
  });
});

class GatheringPeer {
  iceGatheringState: RTCIceGatheringState = 'gathering';
  localDescription: { type: string; sdp: string } | null = null;
  private readonly listeners = new Map<string, Array<(event: Event) => void>>();

  addEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter(candidate => candidate !== listener)
    );
  }

  emit(type: string, event: Event = new Event(type)): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

describe('waitForIceGatheringComplete', () => {
  it('detects ICE candidates already present in local SDP', () => {
    expect(sdpHasIceCandidate('v=0\r\na=candidate:1 1 UDP 1 1.1.1.1 9 typ host\r\n')).toBe(true);
    expect(sdpHasIceCandidate('v=0\r\na=ice-ufrag:abc\r\n')).toBe(false);
  });

  it('resolves as soon as the first ICE candidate arrives', async () => {
    const peer = new GatheringPeer();
    let settled = false;
    const pending = waitForIceGatheringComplete(peer as unknown as RTCPeerConnection, {
      timeoutMs: 1_000,
      resolveOnFirstCandidate: true,
    }).then(() => {
      settled = true;
    });
    expect(settled).toBe(false);
    peer.emit('icecandidate', { candidate: { candidate: 'candidate:1' } } as unknown as Event);
    await pending;
    expect(settled).toBe(true);
  });
});

describe('mapSpecialKeyFromKeyboardEvent', () => {
  it('normalizes space key variants for remote desktop shortcuts', () => {
    expect(mapSpecialKeyFromKeyboardEvent(' ')).toBe('space');
    expect(mapSpecialKeyFromKeyboardEvent('Spacebar')).toBe('space');
    expect(mapSpecialKeyFromKeyboardEvent('Space')).toBe('space');
  });

  it('normalizes arrow keys for modified remote desktop shortcuts', () => {
    expect(mapSpecialKeyFromKeyboardEvent('ArrowRight')).toBe('right');
    expect(mapSpecialKeyFromKeyboardEvent('ArrowLeft')).toBe('left');
  });

  it('normalizes Enter and Return for modifier-preserving desktop shortcuts', () => {
    expect(mapSpecialKeyFromKeyboardEvent('Enter')).toBe('enter');
    expect(mapSpecialKeyFromKeyboardEvent('Return')).toBe('enter');
  });
});

describe('isKeyboardCaptureEnterInputType', () => {
  it('accepts both browser and iOS WebKit return input types', () => {
    expect(isKeyboardCaptureEnterInputType('insertLineBreak')).toBe(true);
    expect(isKeyboardCaptureEnterInputType('insertParagraph')).toBe(true);
    expect(isKeyboardCaptureEnterInputType('insertText')).toBe(false);
  });
});

describe('shouldImmediatelyReconnectTerminalWebRtcPeer', () => {
  it.each([
    ['failed', 'failed'],
    ['closed', 'closed'],
    ['connected', 'failed'],
    ['connected', 'closed'],
  ] as const)('reconnects for terminal peer state %s/%s', (connectionState, iceConnectionState) => {
    expect(
      shouldImmediatelyReconnectTerminalWebRtcPeer({ connectionState, iceConnectionState })
    ).toBe(true);
  });

  it('does not replace a peer during a transient disconnected state', () => {
    expect(
      shouldImmediatelyReconnectTerminalWebRtcPeer({
        connectionState: 'disconnected',
        iceConnectionState: 'disconnected',
      })
    ).toBe(false);
  });
});

describe('WebRTC polling failure classification', () => {
  it('treats gateway and remote tunnel failures as transient polling failures', () => {
    for (const message of [
      'HTTP 502 Bad Gateway',
      'HTTP 504 Gateway Timeout',
      'HTTP 524 A timeout occurred',
      'HTTP 530 Origin DNS error',
      'DNS lookup failed for remote tunnel',
      'We couldn’t reach the remote tunnel for this agent.',
      "We couldn't reach the remote tunnel for this agent.",
    ]) {
      const error = new Error(message);

      expect(isHardWebRtcPollingFailure(error)).toBe(false);
      expect(isTransientWebRtcFailure(error)).toBe(true);
    }
  });

  it('keeps agent errors classified as hard polling failures', () => {
    const error = new Error('agent_error: host rejected WebRTC request');

    expect(isHardWebRtcPollingFailure(error)).toBe(true);
  });

  it('treats WebRTC 404 responses as stale session failures', () => {
    expect(isStaleWebRtcSessionFailure(new Error('HTTP 404 Not Found'))).toBe(true);
    expect(isStaleWebRtcSessionFailure({ status: 404, message: 'Not Found' })).toBe(true);
    expect(isStaleWebRtcSessionFailure(new Error('WebRTC session not found after rollout'))).toBe(
      true
    );
    expect(isTransientWebRtcFailure(new Error('HTTP 404 Not Found'))).toBe(true);
  });

  it('treats a temporarily missing managed generation as recoverable', () => {
    expect(isTransientWebRtcFailure(new Error('No healthy runtime generation is available'))).toBe(
      true
    );
  });

  it('retries while the desktop publisher is still starting', () => {
    expect(isTransientWebRtcFailure(new Error('No ready publisher exists for this stream.'))).toBe(
      true
    );
  });

  it.each([
    'Stream source unavailable',
    'Live stream unavailable. The app, browser tab, or window is no longer active.',
  ])('self-heals a temporarily unavailable stream source: %s', message => {
    expect(isTransientWebRtcFailure(new Error(message))).toBe(true);
  });

  it('retries while a new Cloudflare publisher track is propagating', () => {
    expect(isTransientWebRtcFailure(new Error('Track not found on remote peer'))).toBe(true);
    expect(isTransientWebRtcFailure(new Error('not_found_track_error'))).toBe(true);
  });

  it.each(['authentication_required', 'user_not_found'])(
    'retries a viewer bootstrap that races public auth: %s',
    code => {
      expect(isTransientWebRtcFailure({ payload: { error: code } })).toBe(true);
    }
  );

  it('does not schedule reconnects for stale WebRTC sessions', () => {
    expect(
      shouldScheduleWebRtcPollingFailureReconnect({
        staleSessionFailure: true,
        transientFailure: true,
        exceededFailureLimit: false,
        hardFailure: false,
      })
    ).toBe(false);
    expect(
      shouldScheduleWebRtcPollingFailureReconnect({
        staleSessionFailure: false,
        transientFailure: true,
        exceededFailureLimit: false,
        hardFailure: false,
      })
    ).toBe(true);
  });

  it('terminates stale, hard, and retry-limit polling sessions before creating a replacement', () => {
    expect(
      shouldTerminateWebRtcSessionAfterPollingFailure({
        staleSessionFailure: true,
        transientFailure: true,
        exceededFailureLimit: false,
        hardFailure: false,
      })
    ).toBe(true);
    expect(
      shouldTerminateWebRtcSessionAfterPollingFailure({
        staleSessionFailure: false,
        transientFailure: false,
        exceededFailureLimit: false,
        hardFailure: false,
      })
    ).toBe(true);
    expect(
      shouldTerminateWebRtcSessionAfterPollingFailure({
        staleSessionFailure: false,
        transientFailure: true,
        exceededFailureLimit: true,
        hardFailure: false,
      })
    ).toBe(true);
    expect(
      shouldTerminateWebRtcSessionAfterPollingFailure({
        staleSessionFailure: false,
        transientFailure: true,
        exceededFailureLimit: false,
        hardFailure: false,
      })
    ).toBe(false);
  });

  it('does not keep stale desktop sessions alive after a 404', () => {
    expect(
      shouldKeepConnectedDesktopStaleWebRtcSession({
        staleSessionFailure: true,
        streamType: 'desktop',
        connectionEstablished: true,
      })
    ).toBe(false);
    expect(
      shouldKeepConnectedDesktopStaleWebRtcSession({
        staleSessionFailure: true,
        streamType: 'browser',
        connectionEstablished: true,
      })
    ).toBe(false);
    expect(
      shouldKeepConnectedDesktopStaleWebRtcSession({
        staleSessionFailure: true,
        streamType: 'desktop',
        connectionEstablished: false,
      })
    ).toBe(false);
  });
});
