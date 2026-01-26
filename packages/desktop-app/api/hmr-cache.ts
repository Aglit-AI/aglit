/**
 * hmr-cache.ts
 *
 * Cache-clearing utilities for the HMR dev server.
 * Extracted from dev-server.ts to keep files under the line limit.
 */

const HMR_PERSISTENT_MODULE_MATCHES = [
  '/api/src/services/stt-bridge',
  '/api/src/services/tool/first-party-providers/system/tools/kokoro-bridge',
  '/api/src/services/tool/first-party-providers/system/tools/kokoro-mlx-bridge',
];

const shouldPersistModule = (modulePath: string): boolean =>
  HMR_PERSISTENT_MODULE_MATCHES.some(match => modulePath.includes(match));

/**
 * Clear require cache for all API source files.
 * This forces Node to re-evaluate modules on next require.
 */
export function clearApiCache(): number {
  const toDelete: string[] = [];

  for (const key of Object.keys(require.cache)) {
    if (key.includes('/api/src/') && !key.includes('node_modules') && !shouldPersistModule(key)) {
      toDelete.push(key);
    }
    if (key.includes('/routers/') && !shouldPersistModule(key)) {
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
    if (!key.includes('/api/src/')) {
      continue;
    }

    if (normalized.some(entry => key.includes(entry)) && !shouldPersistModule(key)) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
  }

  return toDelete.length;
}

/**
 * Clear require cache for published-agents modules.
 * This includes both the published-agents dist modules AND
 * desktop-app modules that re-export from published-agents.
 */
export function clearPublishedAgentsCache(): number {
  const toDelete: string[] = [];

  for (const key of Object.keys(require.cache)) {
    if (
      key.includes('@aglit-ai/published-agents') ||
      key.includes('published-agents/dist') ||
      key.includes('published-agents/src') ||
      key.includes('/packages/published-agents/')
    ) {
      toDelete.push(key);
    }
    if (key.includes('/api/src/services/agent/')) {
      toDelete.push(key);
    }
    if (key.includes('default-agent') || key.includes('root-agent')) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
  }

  if (toDelete.length > 0) {
    const samples = toDelete.slice(0, 5).map(k => k.split('/').slice(-3).join('/'));
    console.log(`[HMR] Cache sample: ${samples.join(', ')}${toDelete.length > 5 ? '...' : ''}`);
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
    if (!key.includes('/api/src/')) {
      continue;
    }

    const normalizedKey = key.replace(/\\/g, '/');
    if (patterns.some(pattern => normalizedKey.includes(pattern))) {
      toDelete.push(key);
    }
  }

  for (const key of toDelete) {
    delete require.cache[key];
  }

  return toDelete.length;
}
