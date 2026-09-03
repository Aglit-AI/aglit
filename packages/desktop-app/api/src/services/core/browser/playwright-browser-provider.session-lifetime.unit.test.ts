/// <reference types="jest" />

import fs from 'node:fs';
import path from 'node:path';

describe('PlaywrightBrowserProvider session lifetime', () => {
  it('does not close browser sessions merely because they were idle', () => {
    const source = fs.readFileSync(
      path.join(__dirname, 'playwright-browser-provider.ts'),
      'utf8'
    );

    expect(source).not.toContain('IDLE_TIMEOUT_MS');
    expect(source).not.toContain('checkIdleSessions');
    expect(source).not.toContain('Closing idle browser session');
  });
});
