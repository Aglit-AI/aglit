'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const pipelineRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(pipelineRoot, '../..');
const configuration = require('../workspaces.config.json');
const supported = new Set(['build', 'export', 'watch', 'build-dev', 'deploy', 'deploy-dev']);
function plan(action = 'build', selection) {
  if (!supported.has(action) || selection && !Object.hasOwn(configuration.workspaces, selection)) throw Error('Unknown workspace action or configuration');
  const names = selection ? [selection] : Object.keys(configuration.workspaces).filter(name => configuration.workspaces[name].managed);
  return names.flatMap(name => {
    const cwd = path.resolve(pipelineRoot, configuration.workspaces[name].root);
    if (!cwd.startsWith(path.join(pipelineRoot, 'workspaces') + path.sep)) throw Error('Workspace configuration escapes Pipeline');
    const steps = [];
    const node = (...args) => steps.push({ executable: process.execPath, args, cwd });
    const compiler = (...args) => node(require.resolve('typescript/bin/tsc'), ...args);
    const script = file => node('--experimental-strip-types', path.join(cwd, 'scripts', file));
    if (action === 'watch') {
      if (name === 'defaults') script('watch.ts');
      else compiler('--watch', '--preserveWatchOutput');
    }
    else if (action === 'deploy' || action === 'deploy-dev') script('deploy.ts');
    else {
      if (action !== 'export') {
        if (name === 'defaults') {
          node('--experimental-strip-types', path.join(repoRoot, 'scripts/tools/generate-action-tool-types.ts'));
          node('--experimental-strip-types', path.join(repoRoot, 'packages/root-workspace/scripts/sync-generated-shared-runtime.ts'));
        }
        if (name !== 'aglit') script('clean-dist.ts');
        compiler();
        if (action === 'build-dev') compiler('-p', 'tsconfig.dev.json');
      }
      node(path.join(repoRoot, 'scripts/build/fix-esm-imports.js'));
      if (action === 'build-dev') node(path.join(repoRoot, 'scripts/build/fix-esm-imports.js'), 'dist-dev');
      script('export-defaults.ts');
    }
    return steps.map(step => ({ ...step, name, env: action.endsWith('-dev') ? { AGLIT_ENV: 'development' } : {} }));
  });
}
function main(args) {
  if (args.length > 2) throw Error('Unexpected workspace arguments');
  for (const step of plan(args[0], args[1])) {
    const result = spawnSync(step.executable, step.args, { cwd: step.cwd, env: { ...process.env, ...step.env }, stdio: 'inherit' });
    if (result.error || result.status !== 0) throw Error('Pipeline workspace ' + step.name + ' failed');
  }
}
module.exports = { plan };
if (require.main === module) main(process.argv.slice(2));
