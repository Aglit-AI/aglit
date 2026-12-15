#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { exportBuild } from './build-handoff.mjs';
import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeBuildManifest } from './deployment-bundle.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const source = git(['rev-parse', 'HEAD']);
if (git(['status', '--porcelain', '--untracked-files=normal']) ||
    process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT !== undefined && process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT !== source) {
  throw new Error('Model build requires its exact clean source checkout.');
}
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
execFileSync(pnpm, ['--dir', '../host-setup-shared', 'run', 'build:native'], { stdio: 'inherit' });
execFileSync(pnpm, ['exec', 'tsc'], { stdio: 'inherit' });
await build({
  entryPoints: ['antigravity-acp', 'claude-pool'].map(name => resolve(root, 'packages/runtime-api/src/node/providers/' + name + '.ts')),
  outdir: resolve(root, 'packages/model-proxy-service/dist/src'),
  bundle: true, platform: 'node', target: 'node22', format: 'esm',
});
if (git(['rev-parse', 'HEAD']) !== source || git(['status', '--porcelain', '--untracked-files=normal'])) {
  throw new Error('Model source changed during compilation.');
}
writeBuildManifest(root, source);
if (process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT) exportBuild(root);
