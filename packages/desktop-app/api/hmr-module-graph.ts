import path from 'node:path';
import { realpathSync } from 'node:fs';

type CachedModule = { filename?: string; children?: Array<{ filename?: string }> };
export type HotModuleGraph = Map<string, CachedModule>;

// Every reload walks all of require.cache and every import edge (~17k paths in
// Dev). Loaded module files do not move between reloads, so resolve each path
// once. Changed files are re-resolved by forgetCanonicalHotModulePaths().
const canonicalByFilename = new Map<string, string>();

function resolveCanonical(filename: string): string {
  try { filename = realpathSync(filename); } catch { /* Deleted files retain their last identity. */ }
  const resolved = path.resolve(filename).replace(/\\/g, '/');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function canonical(filename: string): string {
  let resolved = canonicalByFilename.get(filename);
  if (resolved === undefined) {
    resolved = resolveCanonical(filename);
    canonicalByFilename.set(filename, resolved);
  }
  return resolved;
}

/** Drop memoized identities for paths a watcher reported as changed. */
export function forgetCanonicalHotModulePaths(filenames: string[]): void {
  for (const filename of filenames) canonicalByFilename.delete(filename);
}

export const canonicalHotModulePath = canonical;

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
  forgetCanonicalHotModulePaths(changedFiles);
  const parents = new Map<string, Set<string>>();
  for (const [filename, module] of graph) {
    for (const child of module.children ?? []) {
      // Node/tsx can retain bootstrap children without a source filename.
      if (typeof child?.filename !== 'string' || !child.filename) continue;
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

/** Module evaluation is synchronous inside the serialized router publication.
 * Failed candidate factories must not poison future imports made by the still
 * serving generation. No service/native modules are disposed or reconstructed. */
export function beginHotModuleReplacement(filenames: string[]) {
  const cached = new Map(Object.entries(require.cache));
  const children = new Map([...cached.values()].filter(module => module && Array.isArray(module.children)).map(module => [module!, [...module!.children]]));
  let settled = false;
  invalidateHotModules(filenames);
  return {
    commit() { settled = true; },
    rollback() {
      if (settled) return;
      settled = true;
      for (const filename of Object.keys(require.cache)) {
        if (!cached.has(filename)) delete require.cache[filename];
      }
      for (const [filename, module] of cached) require.cache[filename] = module;
      for (const [module, prior] of children) module.children = prior;
    },
  };
}
