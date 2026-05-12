#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT_ENV_PATH = path.resolve(__dirname, '..', '..', '..', '.env.development');
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const IS_WINDOWS = process.platform === 'win32';
const RESERVED_PRODUCTION_PORTS = new Set([49117, 49118, 49119, 49121]);

const readEnvFile = filePath => {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const env = {};
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }
      const eqIndex = trimmed.indexOf('=');
      if (eqIndex === -1) {
        continue;
      }
      const key = trimmed.slice(0, eqIndex).trim();
      const value = trimmed.slice(eqIndex + 1).trim();
      if (key) {
        env[key] = value;
      }
    }
    return env;
  } catch {
    return {};
  }
};

const fileEnv = readEnvFile(ROOT_ENV_PATH);
const resolvePort = (...candidates) => {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const parsed = Number.parseInt(candidate, 10);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }
  return null;
};

const remoteChatPort = resolvePort(process.env.REMOTE_CHAT_PORT, fileEnv.REMOTE_CHAT_PORT, '49219');
const serverPort = resolvePort(
  process.env.SERVER_PORT,
  process.env.PORT,
  fileEnv.SERVER_PORT,
  fileEnv.PORT,
  '49217'
);
const remoteAccessPort = resolvePort(
  process.env.REMOTE_ACCESS_SERVER_PORT,
  fileEnv.REMOTE_ACCESS_SERVER_PORT,
  '49218'
);
const desktopPort = resolvePort(
  process.env.VITE_DESKTOP_APP_PORT,
  fileEnv.VITE_DESKTOP_APP_PORT,
  '5174'
);
const webPort = resolvePort(process.env.VITE_WEB_APP_PORT, fileEnv.VITE_WEB_APP_PORT, '5173');
const electronBridgePort = resolvePort(
  process.env.ELECTRON_BRIDGE_PORT,
  fileEnv.ELECTRON_BRIDGE_PORT,
  '49221'
);

const listListenersUnix = port => {
  if (!port) {
    return [];
  }
  try {
    const output = execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN`, {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    if (!output) {
      return [];
    }
    const lines = output.split('\n').slice(1);
    return lines
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        const parts = line.split(/\s+/);
        return { pid: Number.parseInt(parts[1], 10), command: parts[0] };
      })
      .filter(entry => Number.isFinite(entry.pid));
  } catch (error) {
    if (error && typeof error.status === 'number' && error.status === 1) {
      return [];
    }
    console.warn('[dev-guard] Unable to inspect port', port, error?.message || error);
    return [];
  }
};

const listListenersWindows = port => {
  if (!port) {
    return [];
  }
  try {
    const psScript = [
      `$port = ${port};`,
      '$conns = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue;',
      '$items = @();',
      'foreach ($conn in $conns) {',
      '  $pid = $conn.OwningProcess;',
      '  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$pid" -ErrorAction SilentlyContinue;',
      '  $items += [pscustomobject]@{',
      '    pid = $pid;',
      '    command = $proc.Name;',
      '    commandLine = $proc.CommandLine;',
      '    localPort = $conn.LocalPort',
      '  };',
      '}',
      '$items | ConvertTo-Json -Compress',
    ].join(' ');
    const escapedScript = psScript.replace(/"/g, '\\"');
    const payload = execSync(`powershell -NoProfile -Command "${escapedScript}"`, {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    if (!payload) {
      return [];
    }
    const parsed = JSON.parse(payload);
    const entries = Array.isArray(parsed) ? parsed : [parsed];
    return entries
      .map(entry => ({
        pid: Number.parseInt(entry.pid, 10),
        command: entry.command || '',
        commandLine: entry.commandLine || '',
        localPort: entry.localPort,
      }))
      .filter(entry => Number.isFinite(entry.pid));
  } catch (error) {
    console.warn('[dev-guard] Unable to inspect port', port, error?.message || error);
    return [];
  }
};

const listListeners = port => (IS_WINDOWS ? listListenersWindows(port) : listListenersUnix(port));

const getCommandLineUnix = pid => {
  try {
    return execSync(`ps -p ${pid} -o command=`, {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch {
    return '';
  }
};

const normalizeCommandLine = value => (value || '').replace(/\\/g, '/');

const getCommandLine = pid => {
  if (IS_WINDOWS) {
    return '';
  }
  return getCommandLineUnix(pid);
};

const isElectronDevProcess = commandLine => {
  const normalized = normalizeCommandLine(commandLine).toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    normalized.includes('/packages/desktop-app/scripts/run-dev-electron.js') ||
    normalized.includes('/packages/desktop-app/scripts/launch-electron.js') ||
    normalized.includes('/packages/desktop-app/dist-dev-electron/desktop-app/electron/main.js') ||
    normalized.includes('/packages/desktop-app/.cache/dev-electron-dist/electron.app/contents/macos/electron') ||
    normalized.includes('/library/application support/aglit ai (dev)/')
  );
};

const isKnownDevProcess = commandLine => {
  const normalized = normalizeCommandLine(commandLine);
  if (!normalized) {
    return false;
  }
  if (normalized.includes(normalizeCommandLine(REPO_ROOT))) {
    return true;
  }
  if (normalized.includes('/aglit ai (dev).app/contents/')) {
    return true;
  }
  if (normalized.includes('/dist-dev-electron/')) {
    return true;
  }
  if (normalized.includes('pnpm') && normalized.includes('aglit')) {
    return true;
  }
  return (
    normalized.includes('api/dev-server.ts') ||
    normalized.includes('run-dev-electron') ||
    normalized.includes('launch-electron') ||
    isElectronDevProcess(normalized) ||
    normalized.includes('vite') ||
    normalized.includes('wrangler') ||
    normalized.includes('public-api') ||
    normalized.includes('dev-web') ||
    normalized.includes('dev:update-server')
  );
};

const isAlive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const listProcessRowsUnix = () => {
  try {
    const output = execSync('ps -axo pid=,ppid=,command=', {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf-8',
    }).trim();
    if (!output) {
      return [];
    }
    return output
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        const match = line.match(/^(\d+)\s+(\d+)\s+(.*)$/);
        if (!match) {
          return null;
        }
        return {
          pid: Number.parseInt(match[1], 10),
          ppid: Number.parseInt(match[2], 10),
          commandLine: match[3] || '',
        };
      })
      .filter(entry => entry && Number.isFinite(entry.pid));
  } catch {
    return [];
  }
};

const listProcessRowsWindows = () => {
  try {
    const psScript = [
      '$procs = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine;',
      '$items = @();',
      'foreach ($proc in $procs) {',
      '  $items += [pscustomobject]@{',
      '    pid = $proc.ProcessId;',
      '    ppid = $proc.ParentProcessId;',
      '    commandLine = $proc.CommandLine',
      '  };',
      '}',
      '$items | ConvertTo-Json -Compress',
    ].join(' ');
    const escaped = psScript.replace(/"/g, '\\"');
    const output = execSync(`powershell -NoProfile -Command "${escaped}"`, {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf-8',
    }).trim();
    if (!output) {
      return [];
    }
    const parsed = JSON.parse(output);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows
      .map(row => ({
        pid: Number.parseInt(row.pid, 10),
        ppid: Number.parseInt(row.ppid, 10),
        commandLine: row.commandLine || '',
      }))
      .filter(entry => Number.isFinite(entry.pid) && entry.pid > 0);
  } catch {
    return [];
  }
};

const listProcessRows = () => (IS_WINDOWS ? listProcessRowsWindows() : listProcessRowsUnix());

const collectAncestorPids = rows => {
  const byPid = new Map(rows.map(row => [row.pid, row]));
  const ancestors = new Set([process.pid]);
  let currentPid = process.ppid;
  while (Number.isFinite(currentPid) && currentPid > 0 && !ancestors.has(currentPid)) {
    ancestors.add(currentPid);
    const parent = byPid.get(currentPid);
    if (!parent) {
      break;
    }
    currentPid = parent.ppid;
  }
  return ancestors;
};

const isDuplicateBackgroundWatcher = commandLine => {
  const normalized = normalizeCommandLine(commandLine);
  if (!normalized.includes(normalizeCommandLine(REPO_ROOT))) {
    return isElectronDevProcess(normalized);
  }
  return (
    normalized.includes('node_modules/.bin/vite build --mode development --watch') ||
    normalized.includes('packages/desktop-app/scripts/run-dev.js') ||
    normalized.includes('packages/desktop-app/scripts/run-dev-electron.js') ||
    normalized.includes('packages/desktop-app/scripts/launch-electron.js') ||
    normalized.includes('packages/desktop-app/dist-dev-electron/desktop-app/electron/main.js') ||
    normalized.includes('packages/public-api/infra/scripts/dev-local.js') ||
    normalized.includes('scripts/dev/dev-watch.js')
  );
};

const terminateProcess = async (pid, reason) => {
  console.log(`[dev-guard] Stopping ${pid} (${reason})`);
  if (IS_WINDOWS) {
    try {
      execSync(`taskkill /PID ${pid} /T /F`, { stdio: ['ignore', 'pipe', 'ignore'] });
      return;
    } catch (error) {
      console.warn(`[dev-guard] Failed to taskkill ${pid}:`, error?.message || error);
      return;
    }
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch (error) {
    console.warn(`[dev-guard] Failed to SIGTERM ${pid}:`, error?.message || error);
    return;
  }
  await delay(500);
  if (isAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
      console.log(`[dev-guard] SIGKILL sent to ${pid}`);
    } catch (error) {
      console.warn(`[dev-guard] Failed to SIGKILL ${pid}:`, error?.message || error);
    }
  }
};

const killDuplicateBackgroundWatchers = async () => {
  const rows = listProcessRows();
  const ancestorPids = collectAncestorPids(rows);
  for (const row of rows) {
    if (!Number.isFinite(row.pid) || row.pid <= 0) {
      continue;
    }
    if (ancestorPids.has(row.pid)) {
      continue;
    }
    if (!isDuplicateBackgroundWatcher(row.commandLine || '')) {
      continue;
    }
    await terminateProcess(row.pid, 'duplicate background dev watcher');
  }
};

const allowProdPortCleanup = process.env.AGLIT_DEV_ALLOW_PROD_PORT_CLEANUP === '1';
const requestedPorts = [
  remoteChatPort,
  serverPort,
  remoteAccessPort,
  desktopPort,
  electronBridgePort,
].filter(Boolean);
const reservedPortsToInspect = allowProdPortCleanup
  ? []
  : Array.from(RESERVED_PRODUCTION_PORTS).filter(port => !requestedPorts.includes(port));
const ports = [...new Set([...requestedPorts, ...reservedPortsToInspect])];
const seenPids = new Set();
const forceKillAll = process.env.AGLIT_DEV_FORCE_KILL_PORTS === '1';
const parentPid = process.ppid;

const main = async () => {
  if (reservedPortsToInspect.length > 0) {
    console.log(
      `[dev-guard] Inspecting reserved production ports for stale dev listeners: ${reservedPortsToInspect.join(', ')}`
    );
  }
  for (const port of ports) {
    const listeners = listListeners(port);
    for (const listener of listeners) {
      if (seenPids.has(listener.pid)) {
        continue;
      }
      seenPids.add(listener.pid);
      const commandLine = listener.commandLine || getCommandLine(listener.pid);
      const command = listener.command || '';
      const normalizedCommand = command.toLowerCase();
      const isDefaultVitePort = port === desktopPort || port === webPort;
      const isReservedProductionPort = RESERVED_PRODUCTION_PORTS.has(port);
      // Vite ports are reserved for our dev servers. If something is already listening there,
      // we almost always want to clear it. This avoids "Port is already in use" killing the
      // whole tmux dev stack (Vite strictPort + concurrently -k).
      const isSafeToKillOnVitePort =
        isDefaultVitePort && (normalizedCommand === 'node' || normalizedCommand === 'electron');
      const isSafeToKillOnReservedDevPort =
        isReservedProductionPort && isKnownDevProcess(commandLine);
      if (
        IS_WINDOWS &&
        (command.toLowerCase() === 'powershell.exe' ||
          command.toLowerCase() === 'pwsh.exe' ||
          command.toLowerCase() === 'cmd.exe') &&
        listener.pid === parentPid
      ) {
        console.log(
          `[dev-guard] Skipping parent shell ${listener.pid} (${command}) on port ${port}`
        );
        continue;
      }
      if (
        !forceKillAll &&
        !isSafeToKillOnVitePort &&
        !isSafeToKillOnReservedDevPort &&
        !isKnownDevProcess(commandLine)
      ) {
        console.log(
          `[dev-guard] Skipping ${listener.pid} (${command || 'unknown'}) on port ${port} (not recognized as dev process)`
        );
        continue;
      }
      await terminateProcess(
        listener.pid,
        `${command || 'process'} on port ${port}${
          forceKillAll
            ? ' (forced)'
            : isSafeToKillOnVitePort
              ? ' (reserved Vite port)'
              : isSafeToKillOnReservedDevPort
                ? ' (stale dev listener on reserved prod port)'
                : ''
        }`
      );
    }
  }

  await killDuplicateBackgroundWatchers();
};

main().catch(error => {
  console.warn('[dev-guard] Failed to clean stale dev servers:', error?.message || error);
});
