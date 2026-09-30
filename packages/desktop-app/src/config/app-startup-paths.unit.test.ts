import {
  resolveBrowserHostedStartupPath,
  resolveInitialLocalView,
  resolveLocalViewPath,
} from './app-startup-paths';

describe('app startup paths', () => {
  it('keeps supported local app views mapped directly', () => {
    expect(resolveInitialLocalView('/tasks')).toBe('tasks');
    expect(resolveInitialLocalView('/settings')).toBe('settings');
    expect(resolveInitialLocalView('/setup/local-employee')).toBe('local-employee-setup');
    expect(resolveLocalViewPath('local-employee-setup')).toBe('/setup/local-employee');
    expect(resolveInitialLocalView('/unknown')).toBeUndefined();
  });

  it('recovers unsupported browser-hosted production paths to root', () => {
    expect(
      resolveBrowserHostedStartupPath({
        hostname: 'console.aglit.ai',
        pathname: '/legacy-dead-link',
        isRemotePageMode: false,
        isTwoFactorMode: false,
      })
    ).toBe('/');
  });

  it('preserves valid concrete routes and non-browser-hosted paths', () => {
    expect(
      resolveBrowserHostedStartupPath({
        hostname: 'console.aglit.ai',
        pathname: '/tasks',
        isRemotePageMode: false,
        isTwoFactorMode: false,
      })
    ).toBe('/tasks');
    expect(
      resolveBrowserHostedStartupPath({
        hostname: 'console.aglit.ai',
        pathname: '/employees/device_123/chats/session_789',
        isRemotePageMode: true,
        isTwoFactorMode: false,
      })
    ).toBe('/employees/device_123/chats/session_789');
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
