import { buildOwnedChromeBootstrapArgs } from './chrome-extension-service';

describe('owned Chrome extension bootstrap', () => {
  it('isolates controllable Chrome from personal profiles and binds CDP to loopback', () => {
    expect(
      buildOwnedChromeBootstrapArgs({
        profilePath: '/tmp/Aglit AI/controlled-chrome',
        extensionPath: '/tmp/Aglit AI/chrome-extension',
        bootstrapUrl: 'https://app.aglit.ai/',
      })
    ).toEqual([
      '--user-data-dir=/tmp/Aglit AI/controlled-chrome',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      '--load-extension=/tmp/Aglit AI/chrome-extension',
      '--no-first-run',
      '--no-default-browser-check',
      '--new-window',
      'https://app.aglit.ai/',
    ]);
  });
});
