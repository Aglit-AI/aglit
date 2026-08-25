import fs from 'node:fs';
import path from 'node:path';

const appSource = fs.readFileSync(path.resolve(__dirname, './App.tsx'), 'utf8');

describe('App Tasks route', () => {
  it('keeps provider onboarding from covering the Tasks surface', () => {
    expect(appSource).toContain('skipSetupFlag={skipSetupFlag || isTasksSurface}');
  });

  it('keeps the chat and desktop stream subtree mounted behind Tasks', () => {
    expect(appSource).toContain('data-aglit-persistent-chat-spa-surface="true"');
    expect(appSource).toContain('aria-hidden={isTasksSurface || undefined}');
    expect(appSource).toContain("isTasksSurface ? 'invisible pointer-events-none' : ''");
    expect(appSource).toContain('(remoteScoped && hasMountedNewChatOnce)');
  });
});
