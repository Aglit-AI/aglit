#!/usr/bin/env node
const { execFileSync } = require('child_process');
const os = require('os');

const projectRoot = process.env.AGLIT_VM_GUARDIAN_PROJECT_ROOT || process.cwd();
const intervalMs = Math.max(
  1000,
  Number.parseInt(process.env.AGLIT_VM_GUARDIAN_INTERVAL_MS || '5000', 10)
);
const loadRatioThreshold = Number.parseFloat(process.env.AGLIT_VM_GUARDIAN_LOAD_RATIO || '0.9');
const extremeLoadRatioThreshold = Number.parseFloat(
  process.env.AGLIT_VM_GUARDIAN_EXTREME_LOAD_RATIO || '1.4'
);
const minFreeMemMb = Number.parseFloat(process.env.AGLIT_VM_GUARDIAN_MIN_FREE_MEM_MB || '1024');
const highRunMs = Math.max(
  100,
  Number.parseInt(process.env.AGLIT_VM_GUARDIAN_HIGH_RUN_MS || '350', 10)
);
const highPauseMs = Math.max(
  250,
  Number.parseInt(process.env.AGLIT_VM_GUARDIAN_HIGH_PAUSE_MS || '1400', 10)
);
const extremeRunMs = Math.max(
  100,
  Number.parseInt(process.env.AGLIT_VM_GUARDIAN_EXTREME_RUN_MS || '200', 10)
);
const extremePauseMs = Math.max(
  250,
  Number.parseInt(process.env.AGLIT_VM_GUARDIAN_EXTREME_PAUSE_MS || '2200', 10)
);
const heavyNice = Number.parseInt(process.env.AGLIT_VM_GUARDIAN_HEAVY_NICE || '20', 10);
const streamNice = Number.parseInt(process.env.AGLIT_VM_GUARDIAN_STREAM_NICE || '-5', 10);
const appControlNice = Number.parseInt(process.env.AGLIT_VM_GUARDIAN_APP_CONTROL_NICE || '-2', 10);
const appWorkerNice = Number.parseInt(process.env.AGLIT_VM_GUARDIAN_APP_WORKER_NICE || '0', 10);
const chromeHelperNice =
  process.env.AGLIT_VM_GUARDIAN_CHROME_HELPER_NICE === undefined
    ? 20
    : Number.parseInt(process.env.AGLIT_VM_GUARDIAN_CHROME_HELPER_NICE, 10);
const dryRun = process.env.AGLIT_VM_GUARDIAN_DRY_RUN === '1';
const once = process.env.AGLIT_VM_GUARDIAN_ONCE === '1' || process.argv.includes('--once');
const throttle = process.env.AGLIT_VM_GUARDIAN_THROTTLE !== '0';
const directToolCpuThreshold = Number.parseFloat(
  process.env.AGLIT_VM_GUARDIAN_DIRECT_TOOL_CPU || '20'
);
const myPid = process.pid;
const myPgid = getOwnPgid();
const throttledPids = new Map();

function log(message) {
  console.log('[vm-resource-guardian] ' + message);
}

function run(command, args) {
  if (dryRun) {
    log('dry-run: ' + command + ' ' + args.join(' '));
    return false;
  }
  try {
    execFileSync(command, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function runSudo(command, args) {
  return run('sudo', ['-n', command, ...args]);
}

function sendSignal(pid, signal) {
  if (!pid || pid === myPid || dryRun) {
    return false;
  }
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

function reniceAbsolute(niceValue, pids) {
  if (pids.length === 0) return false;
  const pidArgs = pids.map(String);
  const args =
    process.platform === 'darwin'
      ? [String(niceValue), '-p', ...pidArgs]
      : ['-n', String(niceValue), '-p', ...pidArgs];
  return runSudo('renice', args) || run('renice', args);
}

function getOwnPgid() {
  try {
    return Number.parseInt(
      execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim(),
      10
    );
  } catch {
    return null;
  }
}

function listProcesses() {
  const output = execFileSync('ps', ['axo', 'pid=,pgid=,ni=,pcpu=,rss=,command='], {
    encoding: 'utf8',
  });
  return output
    .split('\n')
    .map(line => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+([0-9.]+)\s+(\d+)\s+(.*)$/);
      if (!match) return null;
      return {
        pid: Number.parseInt(match[1], 10),
        pgid: Number.parseInt(match[2], 10),
        nice: Number.parseInt(match[3], 10),
        cpu: Number.parseFloat(match[4]),
        rssKb: Number.parseInt(match[5], 10),
        command: match[6] || '',
      };
    })
    .filter(Boolean);
}

function reportSiblingGuardians() {
  const siblingCount = listProcesses().filter(
    proc => proc.pid !== myPid && proc.command.includes('scripts/dev/vm-resource-guardian.js')
  ).length;
  if (siblingCount > 0) {
    log(
      'noticed ' +
        siblingCount +
        ' sibling guardian process' +
        (siblingCount === 1 ? '' : 'es') +
        '; leaving them untouched'
    );
  }
}

function isDeployTransport(proc) {
  const command = proc.command;
  return command.includes('/Applications/.aglit-deploys/');
}

function protectedTier(proc) {
  const command = proc.command;
  // Deploy transport is allowed to keep running, but it must not compete with
  // the desktop/stream runtime at protected priority just because its command
  // line mentions an Aglit app destination path.
  if (isDeployTransport(proc)) {
    return null;
  }

  if (
    command.includes('screen-capture-helper') ||
    command.includes('tart-guest-agent') ||
    command.includes('ChromeRemoteDesktopHost') ||
    command.includes('remoting_me2me_host') ||
    /\/System\/Library\/PrivateFrameworks\/SkyLight\.framework\/Resources\/WindowServer/.test(
      command
    ) ||
    /\/usr\/libexec\/replayd/.test(command)
  ) {
    return 'stream';
  }

  if (!command.includes('/Applications/Aglit AI.app/')) {
    return null;
  }

  // Electron renderer/GPU helpers can legitimately spike during app startup or
  // workspace hydration. Keep them normal priority so a hot renderer cannot
  // starve WindowServer, Chrome Remote Desktop, or the capture/control path.
  if (/Aglit AI Helper \(Renderer\)|Aglit AI Helper \(GPU\)/.test(command)) {
    return 'app-worker';
  }

  return 'app-control';
}

function isProtected(proc) {
  return protectedTier(proc) !== null;
}

function isChromeHelper(proc) {
  return /\/Applications\/Google Chrome\.app\/.*Google Chrome Helper/.test(proc.command);
}

function isBackgroundTooling(proc) {
  const command = proc.command;
  if (proc.pid === myPid || proc.pgid === myPgid) return false;
  if (isProtected(proc)) return false;
  if (isDeployTransport(proc)) return true;
  return /chrome-headless-shell|ms-playwright|\/Simulator\.app|CoreSimulator|simctl|xcodebuild|XCBBuildService|SWBBuildService|ibtool|ibtoold|AssetCatalogSimulatorAgent|actool|swift-frontend|\bclang(?:\+\+)?\b|\bld\b|codesign|\bjest\b/.test(
    command
  );
}

function isDirectFormatterOrTest(proc) {
  const command = proc.command;
  if (proc.pid === myPid || proc.pgid === myPgid) return false;
  if (isProtected(proc) || isDeployTransport(proc)) return false;
  if (
    !command.includes(projectRoot) &&
    !command.includes('/Users/admin/Projects/aglit-ai/') &&
    !command.includes('@aglit-ai/')
  ) {
    return false;
  }
  return /(?:^|\s)(?:node\s+)?(?:\.\/)?node_modules\/\.bin\/(?:jest|prettier)\b|\b(?:jest|prettier)\b/.test(
    command
  );
}

function isHeavyRepoWork(proc) {
  const command = proc.command;
  if (proc.pid === myPid || proc.pgid === myPgid) return false;
  if (isProtected(proc)) return false;
  if (
    !command.includes(projectRoot) &&
    !command.includes('/Users/admin/Projects/aglit-ai/') &&
    !command.includes('@aglit-ai/')
  ) {
    return false;
  }
  if (command.includes('scripts/dev/vm-resource-guardian.js')) return false;
  return /(node|pnpm|npm|vite|tsc|esbuild|wrangler|workerd|expo|xcodebuild|jest|rollup|electron-builder)/.test(
    command
  );
}

function reniceProcesses(processes, niceValue, label) {
  if (!Number.isFinite(niceValue)) return;
  const pids = [
    ...new Set(
      processes
        .filter(proc => proc.nice !== niceValue)
        .map(proc => proc.pid)
        .filter(Boolean)
    ),
  ];
  if (pids.length === 0) return;
  reniceAbsolute(niceValue, pids);
  logCount(label + ':' + niceValue, 'set nice ' + niceValue + ' for ' + pids.length + ' ' + label);
}

function setNiceForProcesses(processes, niceValue, label) {
  if (!Number.isFinite(niceValue)) return;
  const pids = [
    ...new Set(
      processes
        .filter(proc => proc.nice !== niceValue)
        .map(proc => proc.pid)
        .filter(Boolean)
    ),
  ];
  if (pids.length === 0) return;
  reniceAbsolute(niceValue, pids);
  logCount(label + ':' + niceValue, 'set nice ' + niceValue + ' for ' + pids.length + ' ' + label);
}

function protectProcesses(processes) {
  const byTier = new Map();
  for (const proc of processes) {
    const tier = protectedTier(proc);
    if (!tier) continue;
    const tierProcesses = byTier.get(tier) || [];
    tierProcesses.push(proc);
    byTier.set(tier, tierProcesses);
  }

  setNiceForProcesses(byTier.get('stream') || [], streamNice, 'stream/control processes');
  setNiceForProcesses(byTier.get('app-control') || [], appControlNice, 'app control processes');
  setNiceForProcesses(byTier.get('app-worker') || [], appWorkerNice, 'app renderer/GPU processes');

  const protectedCount = [...byTier.values()].reduce((count, tierProcesses) => {
    return count + tierProcesses.length;
  }, 0);
  if (protectedCount > 0) {
    logCount('protected', 'protected ' + protectedCount + ' desktop/app/stream processes');
  }
}

const lastCountLogs = new Map();
function logCount(key, message) {
  const now = Date.now();
  const previous = lastCountLogs.get(key);
  if (previous?.message === message && now - previous.at < 60_000) return;
  lastCountLogs.set(key, { message, at: now });
  log(message);
}

function pressureSnapshot() {
  const cpuCount = Math.max(1, os.cpus().length);
  return { loadRatio: os.loadavg()[0] / cpuCount, freeMemMb: os.freemem() / 1024 / 1024 };
}

function throttleProcesses(processes, pressureLabel) {
  if (!throttle) return;
  for (const proc of processes) {
    if (!proc.pid || throttledPids.has(proc.pid)) continue;
    if (proc.cpu < directToolCpuThreshold) continue;
    if (!sendSignal(proc.pid, 'SIGSTOP')) continue;
    logCount(
      'throttle:' + proc.pid,
      'paused direct formatter/test process ' +
        proc.pid +
        ' cpu=' +
        proc.cpu.toFixed(1) +
        '% during ' +
        pressureLabel
    );
    const resumeTimer = setTimeout(() => {
      sendSignal(proc.pid, 'SIGCONT');
      const releaseTimer = setTimeout(() => {
        throttledPids.delete(proc.pid);
      }, pressureLabel === 'extreme pressure' ? extremeRunMs : highRunMs);
      throttledPids.set(proc.pid, releaseTimer);
    }, pressureLabel === 'extreme pressure' ? extremePauseMs : highPauseMs);
    throttledPids.set(proc.pid, resumeTimer);
  }
}

function tick() {
  const processes = listProcesses();
  const protectedProcesses = processes.filter(isProtected);
  const heavyProcesses = processes.filter(isHeavyRepoWork);
  const chromeHelpers = Number.isFinite(chromeHelperNice) ? processes.filter(isChromeHelper) : [];
  const backgroundTooling = processes.filter(isBackgroundTooling);
  const directFormatterOrTests = processes.filter(isDirectFormatterOrTest);
  protectProcesses(protectedProcesses);
  reniceProcesses(heavyProcesses, heavyNice, 'heavy repo processes');
  reniceProcesses(backgroundTooling, heavyNice, 'background tooling processes');
  reniceProcesses(directFormatterOrTests, heavyNice, 'direct formatter/test processes');
  reniceProcesses(chromeHelpers, chromeHelperNice, 'Chrome helper processes');

  const pressure = pressureSnapshot();
  const isHigh = pressure.loadRatio >= loadRatioThreshold || pressure.freeMemMb < minFreeMemMb;
  const isExtreme =
    pressure.loadRatio >= extremeLoadRatioThreshold || pressure.freeMemMb < minFreeMemMb / 2;
  if (isHigh) {
    logCount(
      'pressure',
      'pressure load=' +
        pressure.loadRatio.toFixed(2) +
        'x freeMem=' +
        Math.round(pressure.freeMemMb) +
        'MB; priority shaping' + (throttle ? ' and direct-tool throttling' : ' only')
    );
    throttleProcesses(
      directFormatterOrTests,
      isExtreme ? 'extreme pressure' : 'high pressure'
    );
  }
}

log(
  'starting for ' +
    projectRoot +
    ' interval=' +
    intervalMs +
    'ms throttle=' +
    (throttle ? 'on' : 'off')
);
reportSiblingGuardians();
tick();
if (!once) setInterval(tick, intervalMs);
