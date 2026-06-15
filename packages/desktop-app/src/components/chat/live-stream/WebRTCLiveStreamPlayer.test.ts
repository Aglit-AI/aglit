import { shouldUseTinyLandscapeVisualStreamLayout } from './tinyLandscapeVisualStreamLayout';
import { getLatestVisualFramePath } from './webRtcLiveStreamPlayerFrames';

describe('shouldUseTinyLandscapeVisualStreamLayout', () => {
  const portraitPhone = { width: 390, height: 844 };

  it.each(['desktop', 'app', 'browser'] as const)(
    'uses the landscape layout for %s streams on narrow portrait viewports',
    streamType => {
      expect(
        shouldUseTinyLandscapeVisualStreamLayout({
          suppressInternalLandscapeRotation: false,
          isPreview: false,
          streamType,
          viewportSize: portraitPhone,
        })
      ).toBe(true);
    }
  );

  it('does not rotate previews', () => {
    expect(
      shouldUseTinyLandscapeVisualStreamLayout({
        suppressInternalLandscapeRotation: false,
        isPreview: true,
        streamType: 'app',
        viewportSize: portraitPhone,
      })
    ).toBe(false);
  });

  it('does not force terminal streams into landscape on narrow portrait viewports', () => {
    expect(
      shouldUseTinyLandscapeVisualStreamLayout({
        suppressInternalLandscapeRotation: false,
        isPreview: false,
        streamType: 'terminal',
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

  it('returns null when no frame has a usable path', () => {
    expect(
      getLatestVisualFramePath([
        { type: 'visual', path: '', timestamp: 1 },
        { type: 'visual', path: '   ', timestamp: 2 },
      ])
    ).toBeNull();
  });
});
