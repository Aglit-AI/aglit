export type ProviderAuthLaunchStatus = 'idle' | 'launching' | 'waiting' | 'authenticated' | 'error';

export type ProviderAuthLaunchMode = 'login' | 'relogin';

export function canAdvanceProviderSetupStep({
  requiresCliAuth,
  isProviderAuthenticated,
}: {
  requiresCliAuth: boolean;
  isProviderAuthenticated: boolean;
}): boolean {
  return !requiresCliAuth || isProviderAuthenticated;
}

export function canStartProviderQuickStartLaunch({
  isManualRetry,
  isLaunching,
  authStatus,
}: {
  isManualRetry: boolean;
  isLaunching: boolean;
  authStatus: ProviderAuthLaunchStatus;
}): boolean {
  if (isLaunching) {
    return false;
  }
  if (!isManualRetry && (authStatus === 'launching' || authStatus === 'waiting')) {
    return false;
  }
  return true;
}

export function resolveProviderQuickStartLaunchMode({
  isManualRetry,
  isProviderAuthenticated,
}: {
  isManualRetry: boolean;
  isProviderAuthenticated: boolean;
}): ProviderAuthLaunchMode {
  if (isManualRetry && isProviderAuthenticated) {
    return 'relogin';
  }
  return 'login';
}
