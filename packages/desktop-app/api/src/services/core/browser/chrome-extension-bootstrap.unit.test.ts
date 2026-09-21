import 'reflect-metadata';
import { buildOwnedChromeBootstrapArgs } from './chrome-extension-service';

describe('owned Chrome bootstrap', () => {
  it('isolates controllable Chrome from personal profiles and binds CDP to loopback', () => {
    expect(
      buildOwnedChromeBootstrapArgs({
        profilePath: '/tmp/Aglit AI/controlled-chrome',
      })
    ).toEqual([
      '--user-data-dir=/tmp/Aglit AI/controlled-chrome',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ]);
  });
});
