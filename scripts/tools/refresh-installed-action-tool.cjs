#!/usr/bin/env node
// Run with Node 24: node scripts/tools/refresh-installed-action-tool.cjs ...
const fs = require('node:fs');
const path = require('node:path');
const { refreshActionToolsContent } = require('../../packages/desktop-app/api/src/services/tool/action-tools-content-refresh.cjs');
const values = new Map();
let apply = false;
for (const arg of process.argv.slice(2)) {
  if (arg === '--apply' && !apply) { apply = true; continue; }
  const match = arg.match(/^--(source-tool|user-data|package|tool|expected-target-sha256|provenance)=(.+)$/);
  if (!match || values.has(match[1])) throw new Error(`Unknown or duplicate argument: ${arg}`);
  values.set(match[1], match[2]);
}
for (const key of ['source-tool', 'user-data', 'package', 'tool', 'provenance']) {
  if (!values.get(key)) throw new Error(`Required: --${key}=...`);
}
const packageId = values.get('package');
const toolId = values.get('tool');
if (!['tools', 'app-tools', 'device-tools'].includes(packageId) || !/^custom_[a-zA-Z0-9_-]+$/.test(toolId)) {
  throw new Error('Select one custom tool in tools, app-tools or device-tools');
}
if (apply && !values.has('expected-target-sha256')) throw new Error('--apply requires the inspected --expected-target-sha256');
const sourceRoot = path.resolve(values.get('source-tool'));
const userData = path.resolve(values.get('user-data'));
const targetRoot = path.join(userData, 'action-tools', packageId, toolId);
const metadata = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'metadata.json'), 'utf8'));
if (metadata.storagePath !== `${packageId}/${toolId}` || metadata.entryPoint !== 'main.js') {
  throw new Error('Source metadata must match the selected installed tool and executable main.js');
}
// A scoped refresh cannot change parent bridges. Require a self-contained reviewed
// artifact, including every relative JS import, before touching installed bytes.
const visit = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Scoped artifacts must not contain symlinks');
    if (entry.isDirectory()) { visit(file); continue; }
    if (!entry.isFile() || !/\.[cm]?js$/.test(entry.name)) continue;
    const code = fs.readFileSync(file, 'utf8');
    const pattern = /(?:\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?|\brequire\s*\(\s*|\bimport\s*\(\s*)['"](\.[^'"]+)['"]/g;
    for (const match of code.matchAll(pattern)) {
      const resolved = path.resolve(path.dirname(file), match[1]);
      if (!resolved.startsWith(`${sourceRoot}${path.sep}`) ||
          ![resolved, `${resolved}.js`, `${resolved}.json`, path.join(resolved, 'index.js')].some(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile())) {
        throw new Error(`Scoped artifact has an external or missing relative import: ${path.relative(sourceRoot, file)} -> ${match[1]}`);
      }
    }
  }
};
visit(sourceRoot);
if (!fs.statSync(path.join(sourceRoot, 'main.js')).isFile()) throw new Error('Missing compiled main.js');
const result = refreshActionToolsContent({
  sourceRoot,
  targetRoot,
  backupRoot: path.join(userData, 'action-tools', '.remote-update', 'backups'),
  expectedTargetHash: values.get('expected-target-sha256'),
  provenance: values.get('provenance'),
  dryRun: !apply,
});
console.log(JSON.stringify({ toolId, packageId, targetRoot, ...result }, null, 2));
if (apply && result.conflicts.length) process.exitCode = 2;
