import 'reflect-metadata';
import { buildChromeProfileBootstrapArgs } from './chrome-extension-service';

describe('extension profile Chrome bootstrap', () => {
  it('opens the selected installed-extension profile without injecting flags or CDP', () => {
    expect(
      buildChromeProfileBootstrapArgs({
        profileDirectory: 'Profile 1',
        preferredUrl: 'https://app.aglit.dev/',
      })
    ).toEqual([
      '--profile-directory=Profile 1',
      '--new-window',
      'https://app.aglit.dev/',
    ]);
  });
});
