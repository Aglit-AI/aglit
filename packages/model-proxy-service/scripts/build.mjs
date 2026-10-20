#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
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
if (git(['rev-parse', 'HEAD']) !== source || git(['status', '--porcelain', '--untracked-files=normal'])) {
  throw new Error('Model source changed during compilation.');
}
writeBuildManifest(root, source);
