import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { RouterHotSwapRegistry } from './hmr-router-registry';
import { captureHotModuleGraph, planHotModuleReload, beginHotModuleReplacement, invalidateHotModules, type HotModuleGraph } from './hmr-module-graph';
import { RouteRegistry } from './src/utils/route-registry';
import type { buildRouterFactories, RouterFactoryEntry } from './src/server';

type Services = Parameters<typeof buildRouterFactories>[0];

/** Source-only adapter: native services, providers, permissions, approvals, SDK
 * sockets and peer connections retain their original lifetime and authority. */
export function createNativeSourceRouterHandoff(enabled: boolean, services: Services) {
  if (enabled && (process.env.NODE_ENV !== 'development' ||
      !require('../shared/computer-use-development.cjs').readComputerUseDevelopment()))
    throw Error('Verified original source profile required for handler watching');
  const routers = new RouterHotSwapRegistry();
  const mounted = new Set<string>();
  const applied = new Map<string, string | null>();
  const statusKey = Symbol.for('aglit.native-source-router-handoff.v1');
  const fingerprint = (file: string) => {
    try { return createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;throw error; }
  };
  const status = Object.freeze({version: 1, read: () => ({version: 1, applied: Object.fromEntries(applied)})});
  const decorators = new Map<string, (router: any) => void>();
  let graph: HotModuleGraph = new Map();
  let watcher: { close(): Promise<void> } | undefined;
  const apiRoot = path.join(__dirname, 'src').replace(/\\/g, '/');
  const factories = (): RouterFactoryEntry[] => require('./src/server').buildRouterFactories(services);
  const entries = enabled ? factories() : [];
  const entryFor = (path: string) => entries.find(entry => entry.path === path || entry.aliases?.includes(path));
  const report = (message: string) => console.info('[source-api] ' + message);
  const reload = (files: string[]) => {
    graph = captureHotModuleGraph(graph);
    const plan = planHotModuleReload(files, graph,
      file => routers.acceptsSource(file),
      file => file.startsWith(apiRoot + '/') && !file.includes('/services/') && !file.includes('/runtime/') &&
        !/\/utils\/(?:base-router|route-registry)\.(?:ts|js)$/.test(file));
    if (!plan.invalidated.length && !plan.unaccepted.length) return;
    if (plan.unaccepted.length || !plan.boundaries.length) {
      report('Change is outside registered handlers; native owner retained: ' + plan.unaccepted.map(file => path.relative(apiRoot, file)).join(', '));
      return;
    }
    const hashes = new Map(files.map(file => [file, fingerprint(file)]));
    const candidate = beginHotModuleReplacement(plan.invalidated);
    try {
      invalidateHotModules(Object.keys(require.cache).filter(file => /\/api\/src\/server\.(?:ts|js)$/.test(file.replace(/\\/g, '/'))));
      const available = factories();
      const replacements = new Map<string, any>();
      const registry = RouteRegistry.getInstance();
      const prepared = registry.prepareReplacement(plan.boundaries, () => {
        for (const source of plan.boundaries) {
          for (const mountedPath of routers.pathsForSource(source)) {
            if (!mounted.has(mountedPath)) continue;
            const entry = available.find(entry => entry.path === mountedPath || entry.aliases?.includes(mountedPath));
            if (!entry) throw Error('Registered native handler factory unavailable');
            const router = registry.withRegistrationOwner(entry.sourceFile, entry.build);
            decorators.get(entry.path)?.(router);
            replacements.set(mountedPath, router);
          }
        }
      });
      if (!replacements.size) throw Error('No mounted native handler accepted this update');
      if ([...hashes].some(([file, hash]) => fingerprint(file) !== hash))
        throw Error('Source changed during handler preparation');
      prepared.commit();
      routers.swapRouters(replacements);
      candidate.commit();
      for (const [file, hash] of hashes) applied.set(file, hash);
      graph = captureHotModuleGraph();
      report('Activated handlers without restarting native state: ' + [...replacements.keys()].join(', '));
    } catch (error) {
      candidate.rollback();
      console.error('[source-api] Candidate rejected; serving handlers retained:', error);
    }
  };
  return {
    construct<T>(mountedPath: string, build: () => T): T {
      const entry = entryFor(mountedPath);
      if (!entry) return build();
      routers.registerFactory(entry);
      return RouteRegistry.getInstance().withRegistrationOwner(entry.sourceFile, build);
    },
    configure(mountedPath: string, router: any, decorate: (router: any) => void) {
      decorate(router);
      decorators.set(mountedPath, decorate);
    },
    wrap(mountedPath: string, router: any, name: string) {
      const entry = entryFor(mountedPath);
      if (!entry || !routers.acceptsSource(entry.sourceFile)) return router;
      routers.registerFactory(entry);
      mounted.add(mountedPath);
      return routers.wrapRouter(mountedPath, router, name);
    },
    start() {
      if (!enabled || watcher) return;
      if ((process as any)[statusKey]) throw Error('Native source handler owner already exists');
      (process as any)[statusKey] = status;
      graph = captureHotModuleGraph();
      const changed = new Set<string>();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const observed = require('chokidar').watch(apiRoot, { ignoreInitial: true,
        ignored: /(?:^|[/\\])(?:node_modules|dist|\.git)(?:[/\\]|$)/ });
      observed.on('all', (event: string, file: string) => {
        if (!['add', 'change', 'unlink'].includes(event)) return;
        changed.add(file);clearTimeout(timer);
        timer = setTimeout(() => { const files = [...changed];changed.clear();reload(files); }, 150);
      });
      observed.on('error', (error: Error) => console.error('[source-api] Watch failed:', error.message));
      watcher = { async close() { clearTimeout(timer);await observed.close(); } };
      report('Watching registered native API handlers; native state remains mounted');
    },
    async close() {
      await watcher?.close();watcher = undefined;
      if ((process as any)[statusKey] === status) delete (process as any)[statusKey];
    },
  };
}
