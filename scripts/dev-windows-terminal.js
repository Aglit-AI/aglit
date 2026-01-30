#!/usr/bin/env node

const { spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
const isWin = process.platform === 'win32';

if (!isWin) {
  console.error('dev-windows-terminal.js should only run on Windows.');
  process.exit(1);
}

const run = (command, args, options = {}) =>
  spawnSync(command, args, { stdio: 'inherit', shell: false, windowsHide: true, ...options });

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

const devPorts = [
  5174, 6173, 49117, 8787, 8788,
  8081, 8082, 8083,
  7182, 7183, 7184, 7185, 7186,
];

const listPortPids = port => {
  try {
    const psScript = [
      `$port = ${port};`,
      '$conns = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue;',
      '$pids = @();',
      'foreach ($conn in $conns) { $pids += $conn.OwningProcess }',
      '$pids | Sort-Object -Unique | ConvertTo-Json -Compress',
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
      .map(value => Number.parseInt(value, 10))
      .filter(pid => Number.isFinite(pid) && pid > 0);
  } catch {
    return [];
  }
};

const cleanupDevPorts = () => {
  let killedAny = false;
  for (const port of devPorts) {
    const pids = listPortPids(port);
    if (pids.length === 0) {
      continue;
    }
    for (const pid of pids) {
      try {
        spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore', shell: true, windowsHide: true });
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
  run('node', ['scripts/dev-watch.js'], { cwd: root, shell: true });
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
