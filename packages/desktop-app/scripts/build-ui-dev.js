#!/usr/bin/env node

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(projectRoot, '..', '..');
const args = new Set(process.argv.slice(2));
const watch = args.has('--watch');
const syncCurrent = args.has('--current');
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const node = process.execPath;

const localPublicApiPort = String(
  process.env.AGLIT_LOCAL_PUBLIC_API_PORT ||
    process.env.PUBLIC_API_PORT ||
    process.env.VITE_PUBLIC_API_PORT ||
    '8787'
);
const localDesktopPort = String(process.env.VITE_DESKTOP_APP_PORT || '5174');
const localRemoteAccessPort = String(
  process.env.VITE_REMOTE_ACCESS_SERVER_PORT ||
    process.env.REMOTE_ACCESS_SERVER_PORT ||
    '49218'
);
const localApiPort = String(process.env.SERVER_PORT || '49117');

const env = {
  ...process.env,
  NODE_ENV: 'development',
  AGLIT_DEV_WITH_PUBLIC_API: '1',
  VITE_PUBLIC_API_BASE_URL: process.env.VITE_PUBLIC_API_BASE_URL || `http://127.0.0.1:${localPublicApiPort}`,
  VITE_DESKTOP_APP_PORT: localDesktopPort,
  VITE_REMOTE_ACCESS_SERVER_PORT: localRemoteAccessPort,
  VITE_API_BASE_URL: process.env.VITE_API_BASE_URL || `http://127.0.0.1:${localApiPort}`,
};

const run = (command, commandArgs, cwd = projectRoot) => {
  const result = spawnSync(command, commandArgs, {
    cwd,
    stdio: 'inherit',
    env,
  });
  if ((result.status ?? 1) !== 0) {
    process.exit(result.status ?? 1);
  }
};

run(pnpm, [
  'run',
  syncCurrent ? 'sync:bundled-workspaces:current' : 'sync:bundled-workspaces',
]);

run(node, ['scripts/sync-public-company-assets.js']);

const viteArgs = ['exec', 'vite', 'build', '--mode', 'production'];
if (watch) {
  viteArgs.push('--watch');
}

run(pnpm, viteArgs);
