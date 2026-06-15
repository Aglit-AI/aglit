jest.mock('../../../config/remote-runtime', () => ({
  hasRemoteWorkspaceContext: jest.fn(() => false),
  isPublicRemoteRuntime: jest.fn(() => false),
}));

import {
  compactMobileWebRtcIceServers,
  mapSpecialKeyFromKeyboardEvent,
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
