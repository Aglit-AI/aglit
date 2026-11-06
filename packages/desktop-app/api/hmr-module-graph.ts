import path from 'node:path';
import { realpathSync } from 'node:fs';

type CachedModule = { filename?: string; children?: Array<{ filename: string }> };
export type HotModuleGraph = Map<string, CachedModule>;

function canonical(filename: string): string {
  try { filename = realpathSync(filename); } catch { /* Deleted files retain their last identity. */ }
  const resolved = path.resolve(filename).replace(/\\/g, '/');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Include the last serving graph after a failed replacement. Removing a cache
 * entry must not make its next correction look like an unused module. */
export function captureHotModuleGraph(previous: HotModuleGraph = new Map()): HotModuleGraph {
  const graph = new Map(previous);
  for (const [filename, module] of Object.entries(require.cache)) {
    if (module) graph.set(canonical(filename), module);
  }
  return graph;
}

/** Walk importers only to an explicit acceptance boundary. An unloaded source
 * file has no live consumers and cannot invalidate the application. */
export function planHotModuleReload(
  changedFiles: string[],
  graph: HotModuleGraph,
  accepts: (filename: string) => boolean,
  reloadable: (filename: string) => boolean,
): { invalidated: string[]; boundaries: string[]; unaccepted: string[]; unused: string[] } {
  const parents = new Map<string, Set<string>>();
  for (const [filename, module] of graph) {
    for (const child of module.children ?? []) {
      const key = canonical(child.filename);
      const importers = parents.get(key) ?? new Set<string>();
      importers.add(filename);
      parents.set(key, importers);
    }
  }
  const invalidated = new Set<string>();
  const boundaries = new Set<string>();
  const unused: string[] = [];
  const unaccepted = new Set<string>();
  const visit = (filename: string) => {
    if (invalidated.has(filename) || unaccepted.has(filename)) return;
    if (!reloadable(filename)) { unaccepted.add(filename); return; }
    invalidated.add(filename);
    if (accepts(filename)) { boundaries.add(filename); return; }
    const importers = [...(parents.get(filename) ?? [])];
    if (!importers.length) unaccepted.add(filename);
    for (const parent of importers) visit(parent);
  };
  for (const filename of changedFiles) {
    const key = canonical(filename);
    if (!graph.has(key)) unused.push(filename);
    else visit(key);
  }
  return { invalidated: [...invalidated], boundaries: [...boundaries], unaccepted: [...unaccepted], unused };
}

export function invalidateHotModules(filenames: string[]): void {
  const keys = new Set(filenames.map(canonical));
  for (const filename of Object.keys(require.cache)) {
    if (keys.has(canonical(filename))) delete require.cache[filename];
  }
}
