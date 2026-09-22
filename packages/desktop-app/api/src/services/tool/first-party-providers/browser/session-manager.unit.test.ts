import 'reflect-metadata';
import { PLAYWRIGHT_CHROME_DEFAULT_ARGS_TO_KEEP_DISABLED } from './session-manager';

describe('BrowserSessionManager Chrome launch defaults', () => {
  it('does not alter Playwright extension defaults or inject an extension bundle', () => {
    expect(PLAYWRIGHT_CHROME_DEFAULT_ARGS_TO_KEEP_DISABLED).toEqual([
      '--enable-unsafe-swiftshader',
    ]);
  });
});
