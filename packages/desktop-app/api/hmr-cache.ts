/**
 * hmr-cache.ts
 *
 * Cache-clearing utilities for the HMR dev server.
 * Extracted from dev-server.ts to keep files under the line limit.
 */

/** Normalize a path to forward slashes for consistent matching across platforms. */
const normalizePath = (p: string): string => p.replace(/\\/g, '/');

/** Pure shared contract used by both authorization and task dispatch. */
export const isSharedDelegationContractPath = (filePath: string): boolean =>
  normalizePath(filePath).endsWith('/packages/types/dist/employee-task-delegation.js');

/** Shared provider code is loaded through the workspace package's real path. */
export const isSharedRuntimeApiPath = (filePath: string): boolean =>
  normalizePath(filePath).includes('/packages/runtime-api/provider/') &&
  /\.(?:cjs|js)$/.test(filePath);

/** Desktop runtime composition participates in service reloads. */
export const isDesktopRuntimePlatformPath = (filePath: string): boolean =>
  normalizePath(filePath).endsWith('/api/src/runtime/desktop-codex-platform.ts');

const HMR_PERSISTENT_MODULE_MATCHES = [
  '/api/src/services/stt-bridge',
];

const shouldPersistModule = (modulePath: string): boolean =>
  HMR_PERSISTENT_MODULE_MATCHES.some(match => normalizePath(modulePath).includes(match));

/**
 * Clear require cache for all API source files.
 * This forces Node to re-evaluate modules on next require.
 */
export function clearApiCache(): number {
  const toDelete: string[] = [];

  for (const key of Object.keys(require.cache)) {
    const nk = normalizePath(key);
    if (isSharedDelegationContractPath(nk) || isSharedRuntimeApiPath(nk)) {
      toDelete.push(key);
    }
    if (nk.includes('/api/src/') && !nk.includes('node_modules') && !shouldPersistModule(key)) {
      toDelete.push(key);
    }
    if (nk.includes('/routers/') && !shouldPersistModule(key)) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
  }

  return toDelete.length;
}

export function clearApiCacheForPaths(paths: string[]): number {
  if (!paths.length) {
    return 0;
  }

  const normalized = paths.map(entry => entry.replace(/\\/g, '/'));
  const toDelete: string[] = [];

  for (const key of Object.keys(require.cache)) {
    const nk = normalizePath(key);
    if (!nk.includes('/api/src/')) {
      continue;
    }

    if (normalized.some(entry => nk.includes(entry)) && !shouldPersistModule(key)) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
  }

  return toDelete.length;
}

/**
 * Clear require cache for all files in specified provider directories.
 * This ensures both tool files AND provider files that import them are cleared.
 */
export function clearApiCacheForProviderDirs(patterns: string[]): number {
  if (!patterns.length) {
    return 0;
  }

  const toDelete: string[] = [];

  for (const key of Object.keys(require.cache)) {
    const nk = normalizePath(key);
    if (!nk.includes('/api/src/')) {
      continue;
    }

    if (patterns.some(pattern => nk.includes(pattern))) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
  }

  return toDelete.length;
}
