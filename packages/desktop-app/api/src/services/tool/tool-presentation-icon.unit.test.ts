import { resolveCanonicalToolAppIcon } from './tool-presentation-icon';

describe('resolveCanonicalToolAppIcon', () => {
  it('uses the Chrome application icon even when page metadata supplies the Google icon', () => {
    expect(
      resolveCanonicalToolAppIcon(
        'com.google.Chrome',
        'https://www.google.com/s2/favicons?sz=64&domain_url=https%3A%2F%2Fgoogle.com'
      )
    ).toBe('https://www.google.com/chrome/static/images/chrome-logo-m100.svg');
  });

  it('preserves a non-browser application icon', () => {
    expect(resolveCanonicalToolAppIcon('com.apple.Terminal', 'data:image/png;base64,terminal')).toBe(
      'data:image/png;base64,terminal'
    );
  });
});
