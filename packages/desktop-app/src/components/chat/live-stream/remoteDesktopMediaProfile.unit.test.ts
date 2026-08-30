import {
  REMOTE_DESKTOP_MEDIA_PROFILE,
  buildRemoteDesktopDisplayMediaOptions,
  buildRemoteDesktopSendEncodings,
} from './remoteDesktopMediaProfile';

describe('remote desktop media profile', () => {
  it('preserves native capture pixels while bounding frame rate', () => {
    expect(buildRemoteDesktopDisplayMediaOptions()).toEqual({
      audio: false,
      video: {
        frameRate: { ideal: 24, max: 30 },
      },
    });
  });

  it('uses the same frame-rate ceiling for the publisher encoding', () => {
    expect(buildRemoteDesktopSendEncodings()).toEqual([
      {
        maxBitrate: 20_000_000,
        maxFramerate: REMOTE_DESKTOP_MEDIA_PROFILE.maxFrameRate,
        scaleResolutionDownBy: 1,
      },
    ]);
  });
});
