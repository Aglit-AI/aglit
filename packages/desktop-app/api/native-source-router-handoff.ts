import path from 'node:path';
import fs from 'node:fs';
import { RouterHotSwapRegistry } from './hmr-router-registry';
import { createRegisteredRouterReload } from './hmr-router-reload';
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
  let lastReload: { kind: string; files: string[]; unaccepted?: string[] } | undefined;
  const status = Object.freeze({version: 1, read: () => ({version: 1, watching: Boolean(watcher), applied: Object.fromEntries(applied), lastReload})});
  const decorators = new Map<string, (router: any) => void>();
  let watcher: { close(): Promise<void> } | undefined;
  const apiRoot = path.join(__dirname, 'src').replace(/\\/g, '/');
  const factories = (): RouterFactoryEntry[] => require('./src/server').buildRouterFactories(services);
  const entries = enabled ? factories() : [];
  const entryFor = (path: string) => entries.find(entry => entry.path === path || entry.aliases?.includes(path));
  const report = (message: string) => console.info('[source-api] ' + message);
  const reloadRegistered = createRegisteredRouterReload({
    apiRoot, routers, factories,
    acceptsPath: mountedPath => mounted.has(mountedPath),
    decorate: (entry, router) => decorators.get(entry.path)?.(router),
  });
  const reload = (files: string[]) => {
    try {
      const result = reloadRegistered(files);
      lastReload = {kind: result.kind, files, unaccepted: result.plan.unaccepted};
      if (result.kind === 'deferred')
        report('Change is outside registered handlers; native owner retained: ' + result.plan.unaccepted.map(file => path.relative(apiRoot, file)).join(', '));
      if (result.kind === 'activated') {
        for (const [file, hash] of result.hashes) applied.set(file, hash);
        report('Activated handlers without restarting native state: ' + result.paths.join(', '));
      }
    } catch (error) {
      lastReload = {kind: 'rejected', files};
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
      const previous = decorators.get(mountedPath);
      decorators.set(mountedPath, previous ? next => { previous(next);decorate(next); } : decorate);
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
      const changed = new Set<string>();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const observed = fs.watch(apiRoot, { recursive: true }, (_event, name) => {
        if (!name || /(?:^|[/\\])(?:node_modules|dist|\.git)(?:[/\\]|$)/.test(String(name))) return;
        changed.add(path.resolve(apiRoot, String(name)));clearTimeout(timer);
        timer = setTimeout(() => { const files = [...changed];changed.clear();reload(files); }, 150);
      });
      observed.on('error', (error: Error) => console.error('[source-api] Watch failed:', error.message));
      watcher = { async close() { clearTimeout(timer);observed.close(); } };
      report('Watching registered native API handlers; native state remains mounted');
    },
    async close() {
      await watcher?.close();watcher = undefined;
      if ((process as any)[statusKey] === status) delete (process as any)[statusKey];
    },
  };
}
