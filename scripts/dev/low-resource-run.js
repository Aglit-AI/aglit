#!/usr/bin/env node

const { spawn } = require('child_process');
const { execFile } = require('child_process');
const os = require('os');

const separatorIndex = process.argv.indexOf('--');
const commandArgs =
  separatorIndex >= 0 ? process.argv.slice(separatorIndex + 1) : process.argv.slice(2);

if (commandArgs.length === 0) {
  console.error(
    'Usage: low-resource-run.js -- <command> [args...] (priority only; no SIGSTOP throttling)'
  );
  process.exit(2);
}

const isWin = process.platform === 'win32';
const cpuCount = Math.max(1, os.cpus().length);
const loadRatioThreshold = parseFloat(process.env.AGLIT_LOW_RESOURCE_LOAD_RATIO || '0.55');
const extremeLoadRatioThreshold = parseFloat(
  process.env.AGLIT_LOW_RESOURCE_EXTREME_LOAD_RATIO || '0.9'
);
const minFreeMemMb = parseFloat(process.env.AGLIT_LOW_RESOURCE_MIN_FREE_MEM_MB || '768');
const pollMs = Math.max(250, parseInt(process.env.AGLIT_LOW_RESOURCE_POLL_MS || '1000', 10));
const highRunMs = Math.max(150, parseInt(process.env.AGLIT_LOW_RESOURCE_HIGH_RUN_MS || '450', 10));
const highPauseMs = Math.max(
  250,
  parseInt(process.env.AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS || '1200', 10)
);
const extremeRunMs = Math.max(
  150,
  parseInt(process.env.AGLIT_LOW_RESOURCE_EXTREME_RUN_MS || '250', 10)
);
const extremePauseMs = Math.max(
  250,
  parseInt(process.env.AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS || '1800', 10)
);
const niceLevel = parseInt(process.env.AGLIT_LOW_RESOURCE_NICE || '18', 10);
const alwaysYield = process.env.AGLIT_LOW_RESOURCE_ALWAYS_YIELD !== '0';
const throttleEnabled = false;
const alreadyActive = process.env.AGLIT_LOW_RESOURCE_ACTIVE === '1';

function quoteForShell(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function loadRatio() {
  return os.loadavg()[0] / cpuCount;
}

function freeMemMb() {
  return os.freemem() / 1024 / 1024;
}

function signalGroup(pid, signal) {
  if (isWin || !pid) {
    return false;
  }
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

function reniceGroup(pid, niceValue) {
  if (isWin || !pid || process.platform !== 'darwin') {
    return;
  }
  execFile('renice', [String(niceValue), '-g', String(pid)], error => {
    if (error && process.env.AGLIT_LOW_RESOURCE_DEBUG === '1') {
      console.error(
        `[low-resource-run] Failed to set absolute nice for group ${pid}: ${error.message}`
      );
    }
  });
}

let childCommand = commandArgs[0];
let childArgs = commandArgs.slice(1);

if (!isWin && !alreadyActive) {
  const commandLine = commandArgs.map(quoteForShell).join(' ');
  const priorityPrefix =
    process.platform === 'darwin'
      ? `exec taskpolicy -b nice -n ${niceLevel} sh -c ${quoteForShell(commandLine)}`
      : `exec nice -n ${niceLevel} sh -c ${quoteForShell(commandLine)}`;
  childCommand = 'sh';
  childArgs = ['-c', priorityPrefix];
}

const child = spawn(childCommand, childArgs, {
  stdio: 'inherit',
  detached: !isWin && !alreadyActive,
  env: {
    ...process.env,
    AGLIT_LOW_RESOURCE_ACTIVE: '1',
    NX_DAEMON: process.env.NX_DAEMON || 'false',
  },
});

if (!alreadyActive) {
  reniceGroup(child.pid, niceLevel);
}

let exited = false;
let stopped = false;
let throttleTimer = null;
let resumeTimer = null;
let lastLogMs = 0;

function scheduleThrottle(delayMs = pollMs) {
  if (isWin || alreadyActive || exited || !throttleEnabled) {
    return;
  }
  clearTimeout(throttleTimer);
  throttleTimer = setTimeout(throttleOnce, delayMs);
}

function throttleOnce() {
  if (exited) {
    return;
  }

  const ratio = loadRatio();
  const freeMb = freeMemMb();
  const memoryPressure = Number.isFinite(minFreeMemMb) && minFreeMemMb > 0 && freeMb < minFreeMemMb;
  const isExtreme = ratio >= extremeLoadRatioThreshold || freeMb < minFreeMemMb / 2;
  const isHigh = alwaysYield || ratio >= loadRatioThreshold || memoryPressure;
  if (!isHigh) {
    scheduleThrottle(pollMs);
    return;
  }

  const runMs = isExtreme ? extremeRunMs : highRunMs;
  const pauseMs = isExtreme ? extremePauseMs : highPauseMs;
  const now = Date.now();
  if (now - lastLogMs > 30000) {
    console.error(
      `[low-resource-run] Pressure load=${ratio.toFixed(
        2
      )}x CPU count freeMem=${Math.round(freeMb)}MB; yielding child for ${pauseMs}ms every ${runMs}ms.`
    );
    lastLogMs = now;
  }

  setTimeout(() => {
    if (exited) {
      return;
    }
    stopped = signalGroup(child.pid, 'SIGSTOP');
    resumeTimer = setTimeout(() => {
      if (!exited && stopped) {
        signalGroup(child.pid, 'SIGCONT');
        stopped = false;
      }
      scheduleThrottle(pollMs);
    }, pauseMs);
  }, runMs);
}

function terminate(signal) {
  if (exited) {
    return;
  }
  if (stopped) {
    signalGroup(child.pid, 'SIGCONT');
    stopped = false;
  }
  if (isWin) {
    child.kill(signal);
  } else {
    signalGroup(child.pid, signal);
  }
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    terminate(signal);
  });
}

child.on('exit', (code, signal) => {
  exited = true;
  clearTimeout(throttleTimer);
  clearTimeout(resumeTimer);
  if (signal) {
    const signalNumber = os.constants.signals?.[signal] || 1;
    process.exit(128 + signalNumber);
  }
  process.exit(code ?? 1);
});

child.on('error', error => {
  exited = true;
  console.error(`[low-resource-run] Failed to start child: ${error.message}`);
  process.exit(1);
});

scheduleThrottle();
