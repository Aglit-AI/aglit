import { shouldUseTinyLandscapeVisualStreamLayout } from './tinyLandscapeVisualStreamLayout';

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
