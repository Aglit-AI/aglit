import type { AglitRouteTarget } from '@aglit-ai/types';
import { PathManager } from '../../utils/path-manager';

/** Proxy credentials replace provider login; execution still uses the installed native CLI. */
export const resolveInstalledProxyHarnessProviders = (): Set<AglitRouteTarget> => {
  const installed = new Set<AglitRouteTarget>();
  const paths = {
    codex: () => PathManager.getCodexCliPath(),
    grok: () => PathManager.getGrokCliPath(),
  } as const;
  for (const provider of ['codex', 'grok'] as const) {
    try {
      // These are the same canonical resolvers used by the native adapters.
      paths[provider]();
      installed.add(provider);
    } catch {
      // Missing executables are ineligible, even when proxy authentication is available.
    }
  }
  return installed;
};
