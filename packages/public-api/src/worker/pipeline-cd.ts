/**
 * Package ownership for the existing release adapters. An unmapped package
 * blocks the Full CD claim instead of silently disappearing from delivery.
 */
export const cdResourceIds = ['public-worker', 'testflight', 'google-play', 'website', 'web-app'] as const;
export type CdResourceId = typeof cdResourceIds[number];

const packageResources: Record<string, readonly CdResourceId[]> = {
  // Host delivery has its own native recipe and acceptance state machine.
  'host-app': [],
  'host-setup-shared': [],
  'public-api': ['public-worker'],
  'public-api-client': ['public-worker', 'testflight', 'google-play', 'website', 'web-app'],
  'mobile-app': ['testflight', 'google-play'],
  'web-app': ['website', 'web-app'],
  'shared-ui': ['testflight', 'google-play', 'website', 'web-app'],
  'types': cdResourceIds,
  'crypto': cdResourceIds,
};

export function changedCdResources(paths: readonly string[]): { resources: CdResourceId[]; unsupportedPackages: string[] } {
  const resources = new Set<CdResourceId>();
  const unsupportedPackages = new Set<string>();
  for (const path of paths) {
    const packageName = /^packages\/([a-z][a-z0-9-]*)\//.exec(path)?.[1];
    if (packageName) {
      const owned = packageResources[packageName];
      if (owned) for (const resource of owned) resources.add(resource);
      else unsupportedPackages.add(packageName);
      continue;
    }
    if (/^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|nx\.json)$/.test(path)) {
      for (const resource of cdResourceIds) resources.add(resource);
    } else if (/^(scripts\/|apps\/|infra\/)/.test(path)) {
      unsupportedPackages.add(path.split('/')[0]);
    }
  }
  return { resources: [...resources], unsupportedPackages: [...unsupportedPackages].sort() };
}
