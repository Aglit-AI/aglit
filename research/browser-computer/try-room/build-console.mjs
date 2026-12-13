// Loaded only by this experiment's build.sh. Serve modified modules to Vite
// in memory without touching the working tree or the app's build config.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'vite';
import { applyPatch, parsePatch } from 'diff';

const changes = parsePatch(readFileSync(new URL('./console.patch', import.meta.url), 'utf8'));
const modules = new Map();
for (const change of changes) {
  const path = resolve('../..', change.newFileName.replace(/^b\//, ''));
  const source = applyPatch(readFileSync(path, 'utf8'), change);
  if (source === false) throw Error('Refresh the research overlay for ' + path);
  modules.set(path, source);
}
const pending = new Set(modules.keys());
await build({
  mode: 'production',
  build: { emptyOutDir: true },
  plugins: [{
    name: 'browser-computer-research',
    enforce: 'pre',
    load(id) {
      if (!modules.has(id)) return null;
      pending.delete(id);
      return modules.get(id);
    },
    buildEnd(error) {
      if (!error && pending.size) this.error('Unused research overlay: ' + [...pending].join(', '));
    },
  }],
});
