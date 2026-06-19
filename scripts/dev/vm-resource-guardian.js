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
const chromeHelperNice =
  process.env.AGLIT_VM_GUARDIAN_CHROME_HELPER_NICE === undefined
    ? 20
    : Number.parseInt(process.env.AGLIT_VM_GUARDIAN_CHROME_HELPER_NICE, 10);
const dryRun = process.env.AGLIT_VM_GUARDIAN_DRY_RUN === '1';
const once = process.env.AGLIT_VM_GUARDIAN_ONCE === '1' || process.argv.includes('--once');
// Prefer priority shaping over SIGSTOP time-slicing by default. Pausing a dev
// server that owns a listening socket makes health checks and browser loads
// look hung even though the process still exists.
const throttle = false;
const shutdownSimulators = process.env.AGLIT_VM_GUARDIAN_SHUTDOWN_SIMULATORS === '1';
const simulatorShutdownIntervalMs = Math.max(
  30_000,
  Number.parseInt(process.env.AGLIT_VM_GUARDIAN_SIMULATOR_SHUTDOWN_INTERVAL_MS || '120000', 10)
);
const myPid = process.pid;
const myPgid = getOwnPgid();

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

function stopSiblingGuardians() {
  const siblingPids = listProcesses()
    .filter(
      proc => proc.pid !== myPid && proc.command.includes('scripts/dev/vm-resource-guardian.js')
    )
    .map(proc => proc.pid);
  for (const pid of siblingPids) run('kill', ['-TERM', String(pid)]);
  if (siblingPids.length > 0)
    log(
      'stopped ' +
        siblingPids.length +
        ' sibling guardian process' +
        (siblingPids.length === 1 ? '' : 'es')
    );
}

function isProtected(proc) {
  const command = proc.command;
  return (
    command.includes('/Applications/.aglit-deploys/') ||
    command.includes('/Applications/Aglit AI.app/') ||
    command.includes('screen-capture-helper') ||
    command.includes('tart-guest-agent') ||
    command.includes('ChromeRemoteDesktopHost') ||
    command.includes('remoting_me2me_host') ||
    /\/System\/Library\/PrivateFrameworks\/SkyLight\.framework\/Resources\/WindowServer/.test(
      command
    ) ||
    /\/usr\/libexec\/replayd/.test(command)
  );
}

function isChromeHelper(proc) {
  return /\/Applications\/Google Chrome\.app\/.*Google Chrome Helper/.test(proc.command);
}

function isBackgroundTooling(proc) {
  const command = proc.command;
  if (proc.pid === myPid || proc.pgid === myPgid) return false;
  if (isProtected(proc)) return false;
  return /chrome-headless-shell|ms-playwright|\/Simulator\.app|CoreSimulator|simctl|xcodebuild|XCBBuildService|SWBBuildService|ibtool|ibtoold|AssetCatalogSimulatorAgent|actool|swift-frontend|\bclang(?:\+\+)?\b|\bld\b|codesign|\bjest\b/.test(
    command
  );
}

let lastSimulatorShutdownAt = 0;
function shutdownBootedSimulatorsIfNeeded(processes) {
  if (!shutdownSimulators) return;
  const hasSimulator = processes.some(proc =>
    /CoreSimulator|\/Simulator\.app|simctl/.test(proc.command)
  );
  if (!hasSimulator) return;
  const now = Date.now();
  if (now - lastSimulatorShutdownAt < simulatorShutdownIntervalMs) return;
  lastSimulatorShutdownAt = now;
  run('xcrun', ['simctl', 'shutdown', 'all']);
  run('osascript', ['-e', 'tell application "Simulator" to quit']);
  log('requested simulator shutdown');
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
  run('renice', ['-n', String(niceValue), '-p', ...pids.map(String)]);
  logCount(label + ':' + niceValue, 'set nice ' + niceValue + ' for ' + pids.length + ' ' + label);
}

const protectedTaskPolicyPids = new Set();
const stoppedPgids = new Set();
function protectProcesses(processes) {
  const pids = [...new Set(processes.map(proc => proc.pid).filter(Boolean))];
  if (pids.length === 0) return;
  const renicePids = [
    ...new Set(
      processes
        .filter(proc => proc.nice > -10)
        .map(proc => proc.pid)
        .filter(Boolean)
    ),
  ];
  if (renicePids.length > 0) {
    const pidArgs = renicePids.map(String);
    if (!runSudo('renice', ['-n', '-10', '-p', ...pidArgs])) {
      if (!run('renice', ['-n', '-10', '-p', ...pidArgs])) {
        runSudo('renice', ['-n', '0', '-p', ...pidArgs]) ||
          run('renice', ['-n', '0', '-p', ...pidArgs]);
      }
    }
  }
  for (const pid of pids) {
    if (!protectedTaskPolicyPids.has(pid)) {
      runSudo('taskpolicy', ['-B', '-p', String(pid)]) ||
        run('taskpolicy', ['-B', '-p', String(pid)]);
      protectedTaskPolicyPids.add(pid);
    }
    const processGroup = processes.find(proc => proc.pid === pid)?.pgid;
    if (processGroup && stoppedPgids.has(processGroup)) {
      run('kill', ['-CONT', String(pid)]);
    }
  }
  logCount('protected', 'protected ' + pids.length + ' desktop/app/stream processes');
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

function throttleProcessGroups(processes, pauseMs) {
  const pgids = [
    ...new Set(processes.map(proc => proc.pgid).filter(pgid => pgid && pgid !== myPgid)),
  ];
  if (pgids.length === 0) return;
  for (const pgid of pgids) {
    run('kill', ['-STOP', '-' + pgid]);
    stoppedPgids.add(pgid);
  }
  log('paused ' + pgids.length + ' heavy process groups for ' + pauseMs + 'ms');
  setTimeout(() => {
    for (const pgid of pgids) {
      if (stoppedPgids.has(pgid)) {
        run('kill', ['-CONT', '-' + pgid]);
        stoppedPgids.delete(pgid);
      }
    }
  }, pauseMs).unref?.();
}

function resumeProcessGroups(processes) {
  const pgids = [
    ...new Set(
      processes
        .map(proc => proc.pgid)
        .filter(pgid => pgid && pgid !== myPgid && stoppedPgids.has(pgid))
    ),
  ];
  for (const pgid of pgids) {
    run('kill', ['-CONT', '-' + pgid]);
    stoppedPgids.delete(pgid);
  }
}

let lastThrottleAt = 0;
function tick() {
  const processes = listProcesses();
  const protectedProcesses = processes.filter(isProtected);
  const heavyProcesses = processes.filter(isHeavyRepoWork);
  const chromeHelpers = Number.isFinite(chromeHelperNice) ? processes.filter(isChromeHelper) : [];
  const backgroundTooling = processes.filter(isBackgroundTooling);
  shutdownBootedSimulatorsIfNeeded(processes);
  protectProcesses(protectedProcesses);
  reniceProcesses(heavyProcesses, heavyNice, 'heavy repo processes');
  reniceProcesses(backgroundTooling, heavyNice, 'background tooling processes');
  reniceProcesses(chromeHelpers, chromeHelperNice, 'Chrome helper processes');
  resumeProcessGroups([...heavyProcesses, ...backgroundTooling]);

  const pressure = pressureSnapshot();
  const isExtreme =
    pressure.loadRatio >= extremeLoadRatioThreshold || pressure.freeMemMb < minFreeMemMb / 2;
  const isHigh = pressure.loadRatio >= loadRatioThreshold || pressure.freeMemMb < minFreeMemMb;
  const throttleCandidates = [...heavyProcesses, ...backgroundTooling];
  if (!throttle || !isHigh || throttleCandidates.length === 0) return;

  const runMs = isExtreme ? extremeRunMs : highRunMs;
  const pauseMs = isExtreme ? extremePauseMs : highPauseMs;
  const now = Date.now();
  if (now - lastThrottleAt < runMs + pauseMs) return;
  lastThrottleAt = now;
  log(
    'pressure load=' +
      pressure.loadRatio.toFixed(2) +
      'x freeMem=' +
      Math.round(pressure.freeMemMb) +
      'MB; yielding heavy work'
  );
  setTimeout(() => throttleProcessGroups(throttleCandidates, pauseMs), runMs).unref?.();
}

log(
  'starting for ' +
    projectRoot +
    ' interval=' +
    intervalMs +
    'ms throttle=' +
    (throttle ? 'on' : 'off')
);
stopSiblingGuardians();
tick();
if (!once) setInterval(tick, intervalMs);
