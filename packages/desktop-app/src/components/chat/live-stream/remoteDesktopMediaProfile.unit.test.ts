import {
  REMOTE_DESKTOP_MEDIA_PROFILE,
  buildRemoteDesktopDisplayMediaOptions,
  buildRemoteDesktopSendEncodings,
} from './remoteDesktopMediaProfile';

describe('remote desktop media profile', () => {
  it('bounds native capture pixels and frame rate', () => {
    expect(buildRemoteDesktopDisplayMediaOptions()).toEqual({
      audio: false,
      video: {
        width: { max: 1920 },
        height: { max: 1200 },
        frameRate: { ideal: 20, max: 24 },
      },
    });
  });

  it('uses the same frame-rate ceiling for the publisher encoding', () => {
    expect(buildRemoteDesktopSendEncodings()).toEqual([
      {
        maxBitrate: 10_000_000,
        maxFramerate: REMOTE_DESKTOP_MEDIA_PROFILE.maxFrameRate,
      },
    ]);
  });
});
