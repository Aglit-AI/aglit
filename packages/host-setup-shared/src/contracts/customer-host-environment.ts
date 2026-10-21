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
