#!/usr/bin/env node

const { spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const isWin = process.platform === 'win32';

if (!isWin) {
  console.error('dev-windows-terminal.js should only run on Windows.');
  process.exit(1);
}

const setDefaultEnv = (key, value) => {
  if (process.env[key] === undefined) {
    process.env[key] = value;
  }
};

// Windows defaults for more reliable file watching + automation
setDefaultEnv('AGLIT_POWERSHELL_TIMEOUT_MS', '20000');
setDefaultEnv('AGLIT_DISABLE_NODE_PTY_PREWARM', '1');
setDefaultEnv('CHOKIDAR_USEPOLLING', '1');
setDefaultEnv('CHOKIDAR_INTERVAL', '250');
setDefaultEnv('TSC_WATCHFILE', 'UsePolling');
setDefaultEnv('TSC_WATCHDIRECTORY', 'UsePolling');
setDefaultEnv('WATCHPACK_POLLING', 'true');

const run = (command, args, options = {}) =>
  spawnSync(command, args, { stdio: 'inherit', shell: false, windowsHide: true, ...options });

const resolvePort = (...candidates) => {
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === '') {
      continue;
    }
    const parsed = Number.parseInt(String(candidate), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
};

const commandExists = command => {
  const result = spawnSync('where', [command], { stdio: 'pipe', shell: true, windowsHide: true });
  return result.status === 0 && result.stdout && result.stdout.toString().trim().length > 0;
};

const ensureWindowsTerminal = () => {
  if (commandExists('wt')) {
    return true;
  }

  if (!commandExists('winget')) {
    return false;
  }

  console.log('[dev] Windows Terminal not found. Attempting install via winget...');
  run('winget', [
    'install',
    '--id',
    'Microsoft.WindowsTerminal',
    '-e',
    '--accept-package-agreements',
    '--accept-source-agreements',
  ]);

  return commandExists('wt');
};

const RESERVED_PRODUCTION_PORTS = new Set([49117, 49118, 49119]);
const devPorts = Array.from(
  new Set(
    [
      resolvePort(process.env.VITE_DESKTOP_APP_PORT, 5174),
      resolvePort(process.env.VITE_WEB_APP_PORT, 5173),
      6173, // legacy web dev port
      resolvePort(process.env.SERVER_PORT, process.env.PORT, 49217),
      resolvePort(process.env.REMOTE_ACCESS_SERVER_PORT, 49218),
      resolvePort(process.env.REMOTE_CHAT_PORT, 49219),
      8787,
      8788,
      8081,
      8082,
      8083,
      7182,
      7183,
      7184,
      7185,
      7186,
    ].filter(
      port =>
        Number.isFinite(port) &&
        port > 0 &&
        !RESERVED_PRODUCTION_PORTS.has(Number(port))
    )
  )
);

const listPortListeners = port => {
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
      '  };',
      '}',
      '$items | ConvertTo-Json -Compress',
    ].join(' ');
    const result = spawnSync('powershell', ['-NoProfile', '-Command', psScript], {
      encoding: 'utf8',
      stdio: 'pipe',
      shell: true,
      windowsHide: true,
    });
    if (result.status !== 0 || !result.stdout) {
      return [];
    }
    const payload = result.stdout.trim();
    if (!payload) {
      return [];
    }
    const parsed = JSON.parse(payload);
    const values = Array.isArray(parsed) ? parsed : [parsed];
    return values
      .map(value => ({
        pid: Number.parseInt(value.pid, 10),
        command: value.command || '',
        commandLine: value.commandLine || '',
      }))
      .filter(entry => Number.isFinite(entry.pid) && entry.pid > 0);
  } catch {
    return [];
  }
};

const normalizeCommandLine = value => (value || '').replace(/\\/g, '/').toLowerCase();

const isKnownDevProcess = (commandLine, command) => {
  const normalized = normalizeCommandLine(commandLine);
  if (normalized.includes(normalizeCommandLine(root))) {
    return true;
  }
  return (
    (normalized.includes('pnpm') && normalized.includes('aglit')) ||
    normalized.includes('vite') ||
    normalized.includes('wrangler') ||
    normalized.includes('dev-watch') ||
    normalized.includes('dev-web') ||
    normalized.includes('public-api') ||
    normalized.includes('dev:update-server') ||
    (command || '').toLowerCase() === 'node.exe' ||
    (command || '').toLowerCase() === 'electron.exe'
  );
};

const cleanupDevPorts = () => {
  let killedAny = false;
  const forceKillAll = process.env.AGLIT_DEV_FORCE_KILL_PORTS === '1';
  for (const port of devPorts) {
    const listeners = listPortListeners(port);
    if (listeners.length === 0) {
      continue;
    }
    for (const listener of listeners) {
      if (!forceKillAll && !isKnownDevProcess(listener.commandLine, listener.command)) {
        continue;
      }
      try {
        spawnSync('taskkill', ['/F', '/T', '/PID', String(listener.pid)], {
          stdio: 'ignore',
          shell: true,
          windowsHide: true,
        });
        killedAny = true;
      } catch {
        // ignore
      }
    }
  }
  if (killedAny) {
    console.log('[dev] Freed dev ports before launch.');
  }
};

const cmdArgs = command => [
  '--',
  'cmd.exe',
  '/k',
  command,
];

cleanupDevPorts();

if (!ensureWindowsTerminal()) {
  console.warn('[dev] Windows Terminal not available. Falling back to dev-watch.js.');
  run('node', ['scripts/dev/dev-watch.js'], { cwd: root, shell: true });
  process.exit(0);
}

const desktopCmd = cmdArgs('pnpm --filter @aglit-ai/desktop-app run dev');
const publicApiCmd = cmdArgs('pnpm --filter @aglit-ai/public-api run dev');
const webCmd = cmdArgs('pnpm --filter @aglit-ai/web-app run dev');
const androidCmd = cmdArgs('pnpm --filter @aglit-ai/mobile-app run dev:android');

const windowId = process.env.WT_WINDOW_ID || '0';
const useCurrentTab = Boolean(process.env.WT_SESSION);

if (useCurrentTab) {
  const splitArgs = [
    '-w',
    windowId,
    'split-pane',
    '-H',
    '-d',
    root,
    ...publicApiCmd,
    ';',
    'move-focus',
    'left',
    ';',
    'split-pane',
    '-V',
    '-d',
    root,
    ...webCmd,
    ';',
    'move-focus',
    'right',
    ';',
    'split-pane',
    '-V',
    '-d',
    root,
    ...androidCmd,
  ];

  run('wt', splitArgs, { cwd: root, shell: false });
  const result = run('pnpm', ['--filter', '@aglit-ai/desktop-app', 'run', 'dev'], { cwd: root, shell: true });
  process.exit(result.status ?? 1);
}

const wtArgs = [
  '-w',
  windowId,
  'new-tab',
  '--title',
  'DESKTOP',
  '-d',
  root,
  ...desktopCmd,
  ';',
  'split-pane',
  '-H',
  '-d',
  root,
  ...publicApiCmd,
  ';',
  'move-focus',
  'left',
  ';',
  'split-pane',
  '-V',
  '-d',
  root,
  ...webCmd,
  ';',
  'move-focus',
  'right',
  ';',
  'split-pane',
  '-V',
  '-d',
  root,
  ...androidCmd,
];

const result = run('wt', wtArgs, { cwd: root, shell: false });
process.exit(result.status ?? 1);
