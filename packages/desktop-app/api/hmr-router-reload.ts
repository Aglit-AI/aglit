import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { canonicalHotModulePath, captureHotModuleGraph, planHotModuleReload, beginHotModuleReplacement, invalidateHotModules, type HotModuleGraph } from './hmr-module-graph';
import { RouterHotSwapRegistry } from './hmr-router-registry';
import { RouteRegistry } from './src/utils/route-registry';
import type { RouterFactoryEntry } from './src/server';

function fingerprint(file: string): string | null {
  try { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Atomic source synchronization also reports parent directory events.
    if (code === 'ENOENT' || code === 'EISDIR') return null;
    throw error;
  }
}

/** Both source entrypoints share one acceptance, construction and publication
 * transaction. Native adapters only supply retained services and mount policy. */
export function createRegisteredRouterReload(options: {
  apiRoot: string;
  routers: RouterHotSwapRegistry;
  factories: () => RouterFactoryEntry[];
  acceptsPath?: (mountedPath: string) => boolean;
  decorate?: (entry: RouterFactoryEntry, router: any) => void;
}) {
  let graph: HotModuleGraph = new Map();
  const apiRoot = canonicalHotModulePath(options.apiRoot);
  return (files: string[]) => {
    graph = captureHotModuleGraph(graph);
    const plan = planHotModuleReload(files, graph,
      file => options.routers.acceptsSource(file),
      file => file.startsWith(apiRoot + '/') && !file.includes('/services/') && !file.includes('/runtime/') &&
        !/\/utils\/(?:base-router|route-registry)\.(?:ts|js)$/.test(file));
    if (!plan.invalidated.length && !plan.unaccepted.length)
      return { kind: 'unused' as const, plan };
    if (plan.unaccepted.length || !plan.boundaries.length)
      return { kind: 'deferred' as const, plan };
    const hashes = new Map(files.map(file => [file, fingerprint(file)]));
    const candidate = beginHotModuleReplacement(plan.invalidated);
    try {
      invalidateHotModules(Object.keys(require.cache).filter(file =>
        /\/api\/src\/server\.(?:ts|js)$/.test(file.replace(/\\/g, '/'))));
      const entries = options.factories();
      const entryByPath = new Map<string, RouterFactoryEntry>();
      for (const entry of entries)
        for (const mountedPath of [entry.path, ...(entry.aliases ?? [])]) entryByPath.set(mountedPath, entry);
      const replacements = new Map<string, any>();
      const built = new Map<RouterFactoryEntry, any>();
      const registry = RouteRegistry.getInstance();
      const prepared = registry.prepareReplacement(plan.boundaries, () => {
        for (const source of plan.boundaries) {
          for (const mountedPath of options.routers.pathsForSource(source)) {
            if (options.acceptsPath && !options.acceptsPath(mountedPath)) continue;
            const entry = entryByPath.get(mountedPath);
            if (!entry) throw Error('Registered handler factory unavailable: ' + mountedPath);
            if (!built.has(entry)) {
              const router = registry.withRegistrationOwner(entry.sourceFile, entry.build);
              options.decorate?.(entry, router);
              built.set(entry, router);
            }
            replacements.set(mountedPath, built.get(entry));
          }
        }
      });
      if (!replacements.size) throw Error('No mounted handler accepted this update');
      if ([...hashes].some(([file, hash]) => fingerprint(file) !== hash))
        throw Error('Source changed during handler preparation');
      prepared.commit();
      options.routers.swapRouters(replacements);
      candidate.commit();
      graph = captureHotModuleGraph();
      return { kind: 'activated' as const, plan, paths: [...replacements.keys()], hashes };
    } catch (error) {
      candidate.rollback();
      throw error;
    }
  };
}
