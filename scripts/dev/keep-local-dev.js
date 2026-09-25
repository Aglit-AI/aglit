#!/usr/bin/env node
/**
 * Restarts local dev processes that stop answering.
 * Never signals the packaged production app or its capture helper.
 */
const { spawn, execFileSync } = require('child_process');
const http = require('http');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../..');
const desktopDir = path.join(repoRoot, 'packages/desktop-app');
const probeMs = Number(process.env.AGLIT_DEV_LISTENER_PROBE_MS || 2500);
const pollMs = 5000;
const restartBackoffMs = 20000;

const probe = port =>
  new Promise(resolve => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/health', timeout: probeMs },
      res => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 500);
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });

const processRows = () => {
  const out = execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' });
  const children = new Map();
  const byPid = new Map();
  for (const line of out.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const command = match[3];
    byPid.set(pid, { ppid, command });
    const kids = children.get(ppid) || [];
    kids.push(pid);
    children.set(ppid, kids);
  }
  return { children, byPid };
};

const isPackaged = command =>
  command.includes('/Applications/Aglit AI.app') ||
  command.includes('/Applications/.aglit-deploys/');

const killTree = rootPid => {
  const { children, byPid } = processRows();
  const root = byPid.get(rootPid);
  if (!root || isPackaged(root.command)) return;
  const order = [];
  const walk = pid => {
    for (const child of children.get(pid) || []) walk(child);
    order.push(pid);
  };
  walk(rootPid);
  for (const pid of order) {
    const row = byPid.get(pid);
    if (!row || isPackaged(row.command)) continue;
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
};

const localElectronRoots = () => {
  const { byPid } = processRows();
  return [...byPid.entries()]
    .filter(([, row]) => row.command.includes('scripts/run-dev-electron.js'))
    .map(([pid]) => pid);
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const startLocalElectron = () => {
  const child = spawn('node', ['scripts/run-dev-electron.js'], {
    cwd: desktopDir,
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      SKIP_CODE_SIGNING: '1',
      CSC_NAME: '-',
      NODE_ENV: 'development',
      AGLIT_DEV_USE_PACKAGED_USER_DATA: '0',
      AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN: 'http://127.0.0.1:55218',
      AGLIT_LOCAL_REMOTE_ACCESS_PORT: '55218',
      AGLIT_DEV_SERVER_PORT: '55217',
      SERVER_PORT: '55217',
      REMOTE_ACCESS_SERVER_PORT: '55218',
      AGLIT_RUNTIME_MODE: 'development',
      AGLIT_IS_PACKAGED: '0',
      AGLIT_TUNNEL_PROVIDER: 'local',
    },
  });
  child.unref();
};

const main = async () => {
  let lastRestart = 0;
  for (;;) {
    const healthy = await probe(55218);
    if (!healthy && Date.now() - lastRestart > restartBackoffMs) {
      console.log('[local-dev] port 55218 is not answering; restarting the local runtime');
      for (const pid of localElectronRoots()) killTree(pid);
      await sleep(1000);
      startLocalElectron();
      lastRestart = Date.now();
    }
    await sleep(pollMs);
  }
};

main().catch(error => {
  console.error('[local-dev] supervisor failed', error);
  process.exit(1);
});
