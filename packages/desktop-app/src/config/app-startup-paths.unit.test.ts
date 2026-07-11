import {
  resolveBrowserHostedStartupPath,
  resolveInitialLocalView,
} from './app-startup-paths';

describe('app startup paths', () => {
  it('keeps supported local app views mapped directly', () => {
    expect(resolveInitialLocalView('/tasks')).toBe('tasks');
    expect(resolveInitialLocalView('/settings')).toBe('settings');
    expect(resolveInitialLocalView('/unknown')).toBeUndefined();
  });

  it('recovers unsupported browser-hosted production paths to root', () => {
    expect(
      resolveBrowserHostedStartupPath({
        hostname: 'app.aglit.ai',
        pathname: '/legacy-dead-link',
        isRemotePageMode: false,
        isTwoFactorMode: false,
      })
    ).toBe('/');
  });

  it('preserves valid concrete routes and non-browser-hosted paths', () => {
    expect(
      resolveBrowserHostedStartupPath({
        hostname: 'app.aglit.ai',
        pathname: '/tasks',
        isRemotePageMode: false,
        isTwoFactorMode: false,
      })
    ).toBe('/tasks');
    expect(
      resolveBrowserHostedStartupPath({
        hostname: 'app.aglit.ai',
        pathname: '/devices/device_123/workspaces/workspace_456/chats/session_789',
        isRemotePageMode: true,
        isTwoFactorMode: false,
      })
    ).toBe('/devices/device_123/workspaces/workspace_456/chats/session_789');
    expect(
      resolveBrowserHostedStartupPath({
        hostname: 'dev-box.internal',
        pathname: '/legacy-dead-link',
        isRemotePageMode: false,
        isTwoFactorMode: false,
      })
    ).toBe('/legacy-dead-link');
  });
});
