import { PLAYWRIGHT_CHROME_DEFAULT_ARGS_TO_KEEP_DISABLED } from './session-manager';

describe('BrowserSessionManager Chrome launch defaults', () => {
  it('removes Playwright defaults that disable the prepared Aglit extension', () => {
    expect(PLAYWRIGHT_CHROME_DEFAULT_ARGS_TO_KEEP_DISABLED).toEqual(
      expect.arrayContaining(['--disable-extensions', '--enable-unsafe-swiftshader'])
    );
  });
});
