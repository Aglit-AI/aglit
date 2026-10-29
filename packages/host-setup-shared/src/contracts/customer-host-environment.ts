export type CustomerHostEnvironment = 'development' | 'canary' | 'production';

/** Storage/release routing only. Environment names never confer guest authority. */
export const customerHostEnvironments = Object.freeze({
  development: { profileName: 'Aglit Host Development', guestRuntime: 'local-development', releaseChannel: null },
  canary: { profileName: 'Aglit Customer Host Canary', guestRuntime: 'public-release', releaseChannel: 'canary' },
  production: { profileName: 'Aglit Customer Host', guestRuntime: 'public-release', releaseChannel: 'stable' },
} as const);

export function customerHostEnvironment(input: unknown): CustomerHostEnvironment {
  if (input !== 'development' && input !== 'canary' && input !== 'production') throw Error('Explicit Host environment required');
  return input;
}

// Historical selectors preserve existing profile names only; they are never fetched.
export const customerHostStableReleaseUrl = 'https://github.com/Aglit-AI/host-app-release';
export const customerHostCanaryReleaseUrl = customerHostStableReleaseUrl + '-canary';

/** A launch selector chooses a namespace, never an identity or native grant.
 * Persisted updater preferences must not reinterpret existing profiles. */
export function selectCustomerHostNamespace(launchReleaseUrl?: string, rootInstallFlavor?: 'production' | 'canary') {
  if (rootInstallFlavor !== undefined && rootInstallFlavor !== 'production' && rootInstallFlavor !== 'canary')
    throw Error('Closed customer Host installation flavor required');
  if (launchReleaseUrl !== undefined && launchReleaseUrl !== customerHostStableReleaseUrl && launchReleaseUrl !== customerHostCanaryReleaseUrl)
    throw Error('Canonical customer Host release selector required');
  if (rootInstallFlavor === 'canary' && launchReleaseUrl === customerHostStableReleaseUrl)
    throw Error('Canary installation cannot select the production namespace');
  const selectedReleaseUrl = launchReleaseUrl ?? (rootInstallFlavor === 'canary' ? customerHostCanaryReleaseUrl : undefined);
  const canary = selectedReleaseUrl === customerHostCanaryReleaseUrl;
  return Object.freeze({ environment: canary ? 'canary' as const : 'production' as const,
    profileName: customerHostEnvironments[canary ? 'canary' : 'production'].profileName,
    macBundleName: canary ? 'Aglit AI Canary.app' : 'Aglit AI.app',
    managedAdoption: !canary, ...(selectedReleaseUrl === undefined ? {} : { launchReleaseUrl: selectedReleaseUrl }) });
}
