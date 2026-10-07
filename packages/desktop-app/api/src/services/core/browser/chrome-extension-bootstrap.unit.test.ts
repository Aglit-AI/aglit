import 'reflect-metadata';
import {
  buildChromeProfileBootstrapArgs,
  shouldBootstrapChromeWindow,
} from './chrome-extension-service';

describe('extension profile Chrome bootstrap', () => {
  it('opens the selected installed-extension profile without injecting flags or CDP', () => {
    expect(
      buildChromeProfileBootstrapArgs({
        profileDirectory: 'Profile 1',
        preferredUrl: 'https://console.aglit.app/',
      })
    ).toEqual(['--profile-directory=Profile 1', 'https://console.aglit.app/']);
  });

  it('does not launch another Chrome process for a running browser, even with a URL', () => {
    expect(shouldBootstrapChromeWindow({ chromeRunning: true })).toBe(false);
    expect(
      shouldBootstrapChromeWindow({
        chromeRunning: true,
        preferredUrl: 'https://console.aglit.app/',
      })
    ).toBe(false);
    expect(shouldBootstrapChromeWindow({ chromeRunning: false })).toBe(true);
    expect(
      shouldBootstrapChromeWindow({
        chromeRunning: false,
        preferredUrl: 'https://console.aglit.app/',
      })
    ).toBe(true);
  });
});
