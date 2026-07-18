import fs from 'node:fs';
import path from 'node:path';

const appSource = fs.readFileSync(path.resolve(__dirname, './App.tsx'), 'utf8');

describe('App Tasks route', () => {
  it('keeps provider onboarding from covering the Tasks surface', () => {
    expect(appSource).toContain('skipSetupFlag={skipSetupFlag || isTasksSurface}');
  });
});
