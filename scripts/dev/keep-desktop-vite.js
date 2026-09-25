#!/usr/bin/env node
/**
 * Keeps the desktop Vite server on 127.0.0.1:5174 alive.
 * If another process already owns the port, this waits. It never starts Electron
 * or the production publisher.
 */
const { spawn } = require('child_process');
const net = require('net');
const path = require('path');

const host = '127.0.0.1';
const port = 5174;
const repoRoot = path.resolve(__dirname, '../..');
const desktopDir = path.join(repoRoot, 'packages/desktop-app');
const pollMs = 2000;
const maxRestartDelayMs = 15000;

const portOpen = () =>
  new Promise(resolve => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(800);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const runVite = () =>
  new Promise(resolve => {
    const child = spawn('pnpm', ['run', 'dev:web'], {
      cwd: desktopDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        NODE_ENV: 'development',
        AGLIT_LOCAL_DEV_BUILD: '1',
        AGLIT_DEV_SERVER_PORT: '55217',
        SERVER_PORT: '55217',
        VITE_API_PORT: '55217',
        VITE_API_BASE_URL: 'http://127.0.0.1:55217',
        REMOTE_ACCESS_SERVER_PORT: '55218',
        VITE_DESKTOP_APP_PORT: String(port),
        AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN: 'http://127.0.0.1:55218',
        AGLIT_LOCAL_REMOTE_ACCESS_PORT: '55218',
        AGLIT_DEV_WITH_PUBLIC_API: '0',
        AGLIT_DEV_WITH_ELECTRON: '0',
      },
    });
    child.once('exit', (code, signal) => resolve(signal || code || 0));
    child.once('error', error => {
      console.error(`[desktop-vite] failed to start: ${error.message}`);
      resolve(1);
    });
  });

const main = async () => {
  let restartDelayMs = 1000;
  for (;;) {
    if (await portOpen()) {
      restartDelayMs = 1000;
      await sleep(pollMs);
      continue;
    }
    console.log(`[desktop-vite] ${host}:${port} is down; starting`);
    const status = await runVite();
    console.log(`[desktop-vite] exited (${status}); next attempt in ${restartDelayMs}ms`);
    await sleep(restartDelayMs);
    restartDelayMs = Math.min(restartDelayMs * 2, maxRestartDelayMs);
  }
};

main().catch(error => {
  console.error('[desktop-vite] supervisor failed', error);
  process.exit(1);
});
