import { shouldUseTinyLandscapeVisualStreamLayout } from './tinyLandscapeVisualStreamLayout';
import { getLatestVisualFramePath } from './webRtcLiveStreamPlayerFrames';
import { shouldShowWebRtcFallbackFrame } from './webRtcLiveStreamRenderState';

describe('shouldUseTinyLandscapeVisualStreamLayout', () => {
  const portraitPhone = { width: 390, height: 844 };

  it.each(['desktop', 'app', 'browser'] as const)(
    'uses the landscape layout for full-screen %s streams on narrow portrait viewports',
    streamType => {
      expect(
        shouldUseTinyLandscapeVisualStreamLayout({
          suppressInternalLandscapeRotation: false,
          isFullscreenLike: true,
          isPreview: false,
          streamType,
          viewportSize: portraitPhone,
        })
      ).toBe(true);
    }
  );

  it.each(['desktop', 'app', 'browser'] as const)(
    'does not rotate non-expanded %s streams on narrow portrait viewports',
    streamType => {
      expect(
        shouldUseTinyLandscapeVisualStreamLayout({
          suppressInternalLandscapeRotation: false,
          isFullscreenLike: false,
          isPreview: false,
          streamType,
          viewportSize: portraitPhone,
        })
      ).toBe(false);
    }
  );

  it('does not rotate previews', () => {
    expect(
      shouldUseTinyLandscapeVisualStreamLayout({
        suppressInternalLandscapeRotation: false,
        isFullscreenLike: true,
        isPreview: true,
        streamType: 'app',
        viewportSize: portraitPhone,
      })
    ).toBe(false);
  });

});

describe('getLatestVisualFramePath', () => {
  it('uses the newest visual frame path when explicit last-frame state is missing', () => {
    expect(
      getLatestVisualFramePath([
        { type: 'visual', path: 'frame-old.webp', timestamp: 1 },
        { type: 'visual', path: '', timestamp: 2 },
        { type: 'visual', path: 'frame-new.webp', timestamp: 3 },
      ])
    ).toBe('frame-new.webp');
  });

  it('uses a session asset URI when a visual frame has no path', () => {
    expect(
      getLatestVisualFramePath([
        { type: 'visual', path: '', timestamp: 1 },
        {
          type: 'visual',
          path: '',
          sessionAssetUri: 'aglit-session-asset://frames/frame-new.webp',
          timestamp: 2,
        } as any,
      ])
    ).toBe('aglit-session-asset://frames/frame-new.webp');
  });

  it('returns null when no frame has a usable path', () => {
    expect(
      getLatestVisualFramePath([
        { type: 'visual', path: '', timestamp: 1 },
        { type: 'visual', path: '   ', timestamp: 2 },
      ])
    ).toBeNull();
  });
});

describe('shouldShowWebRtcFallbackFrame', () => {
  it('does not flash the last frame while a connected WebRTC track is waiting to decode', () => {
    expect(
      shouldShowWebRtcFallbackFrame({
        latestFramePath: 'frame-latest.webp',
        hasConnectedRemoteVideoTrack: true,
        hasRenderableVideo: false,
      })
    ).toBe(false);
  });

  it('keeps the last frame visible after WebRTC disconnects', () => {
    expect(
      shouldShowWebRtcFallbackFrame({
        latestFramePath: 'frame-latest.webp',
        hasConnectedRemoteVideoTrack: false,
        hasRenderableVideo: false,
      })
    ).toBe(true);
  });

  it('hides the fallback once decoded WebRTC video is renderable', () => {
    expect(
      shouldShowWebRtcFallbackFrame({
        latestFramePath: 'frame-latest.webp',
        hasConnectedRemoteVideoTrack: true,
        hasRenderableVideo: true,
      })
    ).toBe(false);
  });
});
