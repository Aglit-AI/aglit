#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const dotenv = require('dotenv');

function loadEnvFile(filePath, label) {
  if (!fs.existsSync(filePath)) {
    return false;
  }
  const result = dotenv.config({ path: filePath, override: true });
  if (result.error) {
    console.warn(`[run-dev] Failed to load ${label}:`, result.error.message);
    return false;
  }
  console.log(`[run-dev] Loaded ${label}`);
  return true;
}

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const localRoot = path.resolve(__dirname, '..');

loadEnvFile(path.join(repoRoot, '.env.shared'), '.env.shared');
loadEnvFile(path.join(repoRoot, '.env.development'), '.env.development');
loadEnvFile(path.join(localRoot, '.env.development'), 'packages/desktop-app/.env.development');

const env = { ...process.env };
env.AGLIT_DESKTOP_DIST_DIR = env.AGLIT_DESKTOP_DIST_DIR || 'packages/desktop-app/dist-dev';
env.AGLIT_ELECTRON_DIST_DIR = env.AGLIT_ELECTRON_DIST_DIR || 'dist-dev-electron';
env.AGLIT_DISABLE_DIST_CACHE = env.AGLIT_DISABLE_DIST_CACHE || '1';
// Local dev should not emit GA traffic by default.
env.AGLIT_DISABLE_GOOGLE_ANALYTICS = env.AGLIT_DISABLE_GOOGLE_ANALYTICS || '1';
// Local dev should not emit Cloudflare Web Analytics traffic by default.
env.AGLIT_DISABLE_CLOUDFLARE_ANALYTICS = env.AGLIT_DISABLE_CLOUDFLARE_ANALYTICS || '1';

const serverPort = env.SERVER_PORT || env.PORT || '49217';

const commands = [
  'pnpm run dev:update-server',
  'pnpm run dev:electron',
  `wait-on tcp:${serverPort} && pnpm run dev:web`,
  'pnpm run dev:interfaces',
  'pnpm run dev:public-chat',
];

const pnpmExecPath = process.env.npm_execpath;
let command = 'pnpm';
let args = ['exec', 'concurrently', '-k', ...commands];

if (pnpmExecPath) {
  command = process.execPath;
  args = [pnpmExecPath, ...args];
} else if (process.platform === 'win32') {
  command = 'pnpm.cmd';
}

const child = spawn(command, args, {
  stdio: 'inherit',
  env,
  shell: false,
});

child.on('exit', code => {
  process.exit(code ?? 1);
});
