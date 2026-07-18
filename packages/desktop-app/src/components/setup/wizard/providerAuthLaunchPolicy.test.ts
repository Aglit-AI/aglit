import {
  canAdvanceProviderSetupStep,
  canStartProviderQuickStartLaunch,
  resolveProviderQuickStartLaunchMode,
} from './providerAuthLaunchPolicy';

describe('canAdvanceProviderSetupStep', () => {
  it('allows a saved no-auth provider to advance without CLI authentication', () => {
    expect(
      canAdvanceProviderSetupStep({
        requiresCliAuth: false,
        isProviderAuthenticated: false,
      })
    ).toBe(true);
  });

  it('keeps CLI-auth providers blocked until authentication completes', () => {
    expect(
      canAdvanceProviderSetupStep({
        requiresCliAuth: true,
        isProviderAuthenticated: false,
      })
    ).toBe(false);
  });

  it('allows an authenticated CLI provider to advance', () => {
    expect(
      canAdvanceProviderSetupStep({
        requiresCliAuth: true,
        isProviderAuthenticated: true,
      })
    ).toBe(true);
  });
});

describe('canStartProviderQuickStartLaunch', () => {
  it('blocks launch while a launch attempt is already in progress', () => {
    expect(
      canStartProviderQuickStartLaunch({
        isManualRetry: false,
        isLaunching: true,
        authStatus: 'idle',
      })
    ).toBe(false);
  });

  it('blocks auto-launch when auth is already waiting', () => {
    expect(
      canStartProviderQuickStartLaunch({
        isManualRetry: false,
        isLaunching: false,
        authStatus: 'waiting',
      })
    ).toBe(false);
  });

  it('allows manual retry even if auth status is waiting', () => {
    expect(
      canStartProviderQuickStartLaunch({
        isManualRetry: true,
        isLaunching: false,
        authStatus: 'waiting',
      })
    ).toBe(true);
  });

  it('allows initial launch from idle state', () => {
    expect(
      canStartProviderQuickStartLaunch({
        isManualRetry: false,
        isLaunching: false,
        authStatus: 'idle',
      })
    ).toBe(true);
  });
});

describe('resolveProviderQuickStartLaunchMode', () => {
  it('uses login on first launch', () => {
    expect(
      resolveProviderQuickStartLaunchMode({
        isManualRetry: false,
        isProviderAuthenticated: false,
      })
    ).toBe('login');
  });

  it('uses login on manual retry when provider is not yet authenticated', () => {
    expect(
      resolveProviderQuickStartLaunchMode({
        isManualRetry: true,
        isProviderAuthenticated: false,
      })
    ).toBe('login');
  });

  it('uses relogin on manual retry when provider is already authenticated', () => {
    expect(
      resolveProviderQuickStartLaunchMode({
        isManualRetry: true,
        isProviderAuthenticated: true,
      })
    ).toBe('relogin');
  });
});
