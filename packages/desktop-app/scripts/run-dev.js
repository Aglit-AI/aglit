#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');
const dotenv = require('dotenv');
const { applyDevUserDataIsolation } = require('./dev-user-data');
const { resolveViteWorktreeConfig } = require('../../../scripts/dev/vite-worktree-config.cjs');
const useAdHocDevSigning = process.platform === 'darwin' && process.env.CSC_NAME === '-';

// CLI/package-script service and Vite port choices take precedence over shared env defaults.
// Capture only orchestration settings; credentials and runtime identity keep their
// existing env-file precedence and development isolation.
const explicitServiceSelection = Object.fromEntries(
  [
    'AGLIT_DEV_WITH_PUBLIC_API',
    'AGLIT_DEV_WITH_ELECTRON',
    'AGLIT_DEV_WITH_API',
    'AGLIT_DEV_WATCH_WORKSPACES',
    'AGLIT_DEV_WATCH_INTERFACES',
    'AGLIT_DEV_WATCH_PUBLIC_CHAT',
    'AGLIT_DEV_WATCH_WEB_APP',
    'AGLIT_LOCAL_DESKTOP_VITE_PORT',
    'VITE_DESKTOP_APP_PORT',
    'AGLIT_LOCAL_APP_VITE_PORT',
    'VITE_APP_PORT',
  ]
    .filter(key => Object.prototype.hasOwnProperty.call(process.env, key))
    .map(key => [key, process.env[key]])
);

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
const lockDir = path.join(repoRoot, '.dev-locks');
const desktopDevLockPath = path.join(lockDir, 'desktop-dev.lock.json');

function isPidAlive(pid) {
  const numericPid = Number.parseInt(String(pid), 10);
  if (!Number.isFinite(numericPid) || numericPid <= 0) {
    return false;
  }
  try {
    process.kill(numericPid, 0);
    return true;
  } catch {
    return false;
  }
}

function listRunningDesktopDevPids() {
  if (process.platform === 'win32') {
    try {
      const psScript = [
        '$rows = Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine;',
        '$rows | ConvertTo-Json -Compress',
      ].join(' ');
      const escaped = psScript.replace(/"/g, '\\"');
      const payload = execSync(`powershell -NoProfile -Command "${escaped}"`, {
        stdio: ['ignore', 'pipe', 'ignore'],
        encoding: 'utf-8',
        windowsHide: true,
      }).trim();
      if (!payload) {
        return [];
      }
      const parsed = JSON.parse(payload);
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      return rows
        .map(row => ({
          pid: Number.parseInt(row.ProcessId, 10),
          commandLine: (row.CommandLine || '').replace(/\\/g, '/'),
        }))
        .filter(
          row =>
            Number.isFinite(row.pid) &&
            row.pid > 0 &&
            row.commandLine.includes('packages/desktop-app/scripts/run-dev.js')
        )
        .map(row => row.pid);
    } catch {
      return [];
    }
  }

  try {
    const rows = execSync('ps -axo pid=,command=', {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf-8',
    })
      .trim()
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
    const pids = [];
    for (const row of rows) {
      const match = row.match(/^(\d+)\s+(.*)$/);
      if (!match) {
        continue;
      }
      const pid = Number.parseInt(match[1], 10);
      const commandLine = (match[2] || '').replace(/\\/g, '/');
      if (
        Number.isFinite(pid) &&
        pid > 0 &&
        commandLine.includes('/packages/desktop-app/scripts/run-dev.js')
      ) {
        pids.push(pid);
      }
    }
    return pids;
  } catch {
    return [];
  }
}

function readJsonFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

function tryWriteDesktopDevLock() {
  fs.mkdirSync(lockDir, { recursive: true });
  const payload =
    JSON.stringify(
      { pid: process.pid, startedAt: new Date().toISOString(), cwd: process.cwd() },
      null,
      2
    ) + '\n';
  try {
    fs.writeFileSync(desktopDevLockPath, payload, { encoding: 'utf-8', flag: 'wx' });
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
}

function clearDesktopDevLock() {
  const current = readJsonFile(desktopDevLockPath);
  if (!current || Number(current.pid) !== process.pid) {
    return;
  }
  try {
    fs.rmSync(desktopDevLockPath, { force: true });
  } catch {
    // Ignore lock cleanup errors during shutdown.
  }
}

function ensureSingleDesktopDevInstance() {
  const runningOwner = listRunningDesktopDevPids().find(
    pid => pid !== process.pid && isPidAlive(pid)
  );
  if (runningOwner) {
    console.log(
      `[run-dev] Existing desktop dev instance owns the workspace (pid=${runningOwner}); ` +
        'exiting this new attempt. Reuse tmux session aglit-dev.'
    );
    return false;
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (tryWriteDesktopDevLock()) return true;
    const current = readJsonFile(desktopDevLockPath);
    const existingPid = Number(current?.pid);
    if (existingPid !== process.pid && isPidAlive(existingPid)) {
      console.log(
        `[run-dev] Existing desktop dev lock owner wins (pid=${existingPid}); ` +
          'exiting this new attempt. Reuse tmux session aglit-dev.'
      );
      return false;
    }
    try {
      fs.rmSync(desktopDevLockPath, { force: true });
    } catch {}
  }
  throw new Error('Could not acquire the desktop dev ownership lock');
}

if (!ensureSingleDesktopDevInstance()) {
  process.exit(0);
}

loadEnvFile(path.join(repoRoot, '.env.shared'), '.env.shared');
loadEnvFile(path.join(repoRoot, '.env.development'), '.env.development');
loadEnvFile(path.join(localRoot, '.env.development'), 'packages/desktop-app/.env.development');
Object.assign(process.env, explicitServiceSelection);
if (useAdHocDevSigning) process.env.CSC_NAME = '-';
// This executable is always the development orchestrator, even when it was invoked by a
// packaged Aglit terminal whose inherited NODE_ENV says production.
applyDevUserDataIsolation(process.env, { force: true });

const env = { ...process.env, NODE_ENV: 'development' };
delete env.AGLIT_SUPERVISED_GENERATION;
delete env.AGLIT_DEPLOY_GENERATION_ID;
delete env.AGLIT_MANAGED_GENERATION_NICE;
// Ordinary local Electron must keep the isolated Dev store. Sharing the packaged
// sqlite with the running production app dual-writes task state and stalls prod runs.
if (!String(env.AGLIT_DEV_USE_PACKAGED_USER_DATA || '').trim()) {
  env.AGLIT_DEV_USE_PACKAGED_USER_DATA = '0';
}
if (env.REMOTE_ACCESS_SERVER_PORT) {
  env.VITE_REMOTE_ACCESS_SERVER_PORT = env.REMOTE_ACCESS_SERVER_PORT;
}
if (env.SERVER_PORT) {
  env.VITE_API_BASE_URL = `http://127.0.0.1:${env.SERVER_PORT}`;
}
const appendNodeOldSpaceLimit = (targetEnv, limitMb) => {
  const normalizedLimit = Number.parseInt(String(limitMb || ''), 10);
  if (!Number.isFinite(normalizedLimit) || normalizedLimit <= 0) {
    return;
  }
  const current = String(targetEnv.NODE_OPTIONS || '');
  if (current.includes('--max-old-space-size=')) {
    return;
  }
  targetEnv.NODE_OPTIONS = `${current} --max-old-space-size=${normalizedLimit}`.trim();
};

env.AGLIT_DEV_NODE_OLD_SPACE_MB = env.AGLIT_DEV_NODE_OLD_SPACE_MB || '1024';
appendNodeOldSpaceLimit(env, env.AGLIT_DEV_NODE_OLD_SPACE_MB);
env.AGLIT_VITE_MAX_PARALLEL_FILE_OPS = env.AGLIT_VITE_MAX_PARALLEL_FILE_OPS || '1';
env.ROLLUP_MAX_PARALLEL_FILE_OPS =
  env.ROLLUP_MAX_PARALLEL_FILE_OPS || env.AGLIT_VITE_MAX_PARALLEL_FILE_OPS;
env.AGLIT_VITE_FORCE_OPTIMIZE_DEPS = env.AGLIT_VITE_FORCE_OPTIMIZE_DEPS || '0';
env.AGLIT_VITE_ENABLE_CHECKER = env.AGLIT_VITE_ENABLE_CHECKER || '0';
env.AGLIT_VITE_REPORT_COMPRESSED_SIZE = env.AGLIT_VITE_REPORT_COMPRESSED_SIZE || '0';
env.AGLIT_DESKTOP_DIST_DIR = env.AGLIT_DESKTOP_DIST_DIR || 'packages/desktop-app/dist-dev';
env.AGLIT_ELECTRON_DIST_DIR = env.AGLIT_ELECTRON_DIST_DIR || 'dist-dev-electron';
env.AGLIT_DISABLE_DIST_CACHE = env.AGLIT_DISABLE_DIST_CACHE || '1';
env.AGLIT_DISABLE_CONTAINER_BACKEND = env.AGLIT_DISABLE_CONTAINER_BACKEND || '1';
env.AGLIT_SKIP_STARTUP_RUNTIME_ENSURE = env.AGLIT_SKIP_STARTUP_RUNTIME_ENSURE || '1';
// Local dev should not emit GA traffic by default.
env.AGLIT_DISABLE_GOOGLE_ANALYTICS = env.AGLIT_DISABLE_GOOGLE_ANALYTICS || '1';
// Local dev should not emit Cloudflare Web Analytics traffic by default.
env.AGLIT_DISABLE_CLOUDFLARE_ANALYTICS = env.AGLIT_DISABLE_CLOUDFLARE_ANALYTICS || '1';
const enableWorkspaceWatchers = String(env.AGLIT_DEV_WATCH_WORKSPACES || '0') !== '0';
const enableInterfaceWatchers = String(env.AGLIT_DEV_WATCH_INTERFACES || '0') !== '0';
const enablePublicChatWatch = String(env.AGLIT_DEV_WATCH_PUBLIC_CHAT || '0') !== '0';
const enableWebAppWatch = String(env.AGLIT_DEV_WATCH_WEB_APP || '0') !== '0';
// Standalone desktop dev keeps its historical Public API default, while callers such as the
// root tmux stack can explicitly disable it and keep a single owner for ports 8787-8789.
const enablePublicApiDev = String(env.AGLIT_DEV_WITH_PUBLIC_API ?? '1') === '1';
const enableElectronDev = String(env.AGLIT_DEV_WITH_ELECTRON || '1') !== '0';
const enableStandaloneApiDev = !enableElectronDev && String(env.AGLIT_DEV_WITH_API ?? '1') !== '0';
const desktopVitePort = resolveViteWorktreeConfig(localRoot, 'desktop', env, 5174).server.port;
env.VITE_DESKTOP_APP_PORT = String(desktopVitePort);
env.VITE_DEV_SERVER_URL ||= `http://127.0.0.1:${desktopVitePort}`;
const appVitePort = enableWebAppWatch
  ? resolveViteWorktreeConfig(path.join(repoRoot, 'packages/web-app'), 'app', env, 6173).server.port
  : null;

if (enablePublicApiDev) {
  env.AGLIT_DEV_WITH_PUBLIC_API = '1';
  env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL =
    env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL ||
    `http://127.0.0.1:${env.AGLIT_LOCAL_PUBLIC_API_PORT || env.PUBLIC_API_PORT || '8787'}/api/models/v1`;
} else {
  env.AGLIT_DEV_WITH_PUBLIC_API = '0';
}

const commands = [
  `node scripts/run-dev-service.js --label desktop-vite --port ${desktopVitePort} --host 127.0.0.1 -- pnpm run dev:web`,
];

if (enableStandaloneApiDev) {
  commands.push(
    `node scripts/run-dev-service.js --label desktop-api --port ${env.SERVER_PORT || '49117'} --host 127.0.0.1 -- pnpm run dev:api`
  );
}

if (enableElectronDev) {
  commands.push(
    `node scripts/wait-for-dev-service.js --label desktop-vite --port ${desktopVitePort} --host 127.0.0.1 --timeout-ms 180000 && pnpm run dev:electron`
  );
} else {
  console.log(
    enableStandaloneApiDev
      ? '[run-dev] Dev Electron disabled; the source API remains enabled for hosted chat/runtime validation.'
      : '[run-dev] Dev Electron and source API disabled; renderer requests use the explicitly configured backend.'
  );
}

if (enablePublicApiDev) {
  commands.splice(
    1,
    0,
    `node scripts/run-dev-service.js --label public-api --port ${env.AGLIT_LOCAL_PUBLIC_API_PORT || env.PUBLIC_API_PORT || '8787'} --host localhost -- bash ${path.join(repoRoot, 'scripts', 'dev', 'run-public-api-stack.sh')}`
  );
} else {
  console.log(
    '[run-dev] Public API/Wrangler dev disabled. Set AGLIT_DEV_WITH_PUBLIC_API=1 when editing public API routes or workers.'
  );
}

if (enableWebAppWatch) {
  commands.splice(
    3,
    0,
    `node scripts/run-dev-service.js --label web-app-vite --port ${appVitePort} --host 127.0.0.1 -- pnpm --filter @aglit-ai/web-app run dev:app`
  );
} else {
  console.log(
    '[run-dev] Authenticated web-app watcher disabled. Set AGLIT_DEV_WATCH_WEB_APP=1 to restore console.aglit.app HMR.'
  );
}

if (enableWorkspaceWatchers) {
  commands.splice(
    1,
    0,
    'pnpm --filter @aglit-ai/types run watch',
    'pnpm --filter @aglit-ai/public-api-client run watch',
    'pnpm --filter @aglit-ai/sdk run dev',
    'pnpm run dev:aglit-packages'
  );
} else {
  console.log(
    '[run-dev] Workspace package watchers disabled. Set AGLIT_DEV_WATCH_WORKSPACES=1 to restore them.'
  );
}

if (enableInterfaceWatchers) {
  commands.push('pnpm run dev:interfaces');
} else {
  console.log(
    '[run-dev] Interface/schema watchers disabled by default. Set AGLIT_DEV_WATCH_INTERFACES=1 when editing tool or schema contracts.'
  );
}

if (enablePublicChatWatch) {
  commands.push('pnpm run dev:public-chat');
} else {
  console.log(
    '[run-dev] Public chat build watcher disabled. Set AGLIT_DEV_WATCH_PUBLIC_CHAT=1 when editing public chat assets.'
  );
}

const pnpmExecPath = process.env.npm_execpath;
let command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const strictDevOrchestration = String(process.env.AGLIT_DEV_STRICT_ORCHESTRATION || '0') === '1';
let args = ['exec', 'concurrently', ...(strictDevOrchestration ? ['-k'] : []), ...commands];
if (!strictDevOrchestration) {
  console.log(
    '[run-dev] Non-strict orchestration enabled: non-critical watcher exits will not tear down desktop dev'
  );
}

if (pnpmExecPath) {
  const normalizedExecPath = pnpmExecPath.toLowerCase();
  const isNodeLauncher =
    normalizedExecPath.endsWith('.js') ||
    normalizedExecPath.endsWith('.cjs') ||
    normalizedExecPath.endsWith('.mjs');

  if (isNodeLauncher) {
    command = process.execPath;
    args = [pnpmExecPath, ...args];
  } else {
    command = pnpmExecPath;
  }
}

const child = spawn(command, args, {
  stdio: 'inherit',
  env,
  shell: false,
  windowsHide: true,
});

process.on('SIGINT', () => {
  clearDesktopDevLock();
  try {
    child.kill('SIGINT');
  } catch {
    // Ignore shutdown errors.
  }
  process.exit(130);
});

process.on('SIGTERM', () => {
  clearDesktopDevLock();
  try {
    child.kill('SIGTERM');
  } catch {
    // Ignore shutdown errors.
  }
  process.exit(143);
});

process.on('exit', () => {
  clearDesktopDevLock();
});

child.on('exit', code => {
  clearDesktopDevLock();
  process.exit(code ?? 1);
});
