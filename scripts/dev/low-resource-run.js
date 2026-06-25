#!/usr/bin/env node

const { spawn } = require('child_process');
const { execFile } = require('child_process');
const os = require('os');

const separatorIndex = process.argv.indexOf('--');
const commandArgs =
  separatorIndex >= 0 ? process.argv.slice(separatorIndex + 1) : process.argv.slice(2);

if (commandArgs.length === 0) {
  console.error(
    'Usage: low-resource-run.js -- <command> [args...] (low-priority with optional duty-cycle throttling)'
  );
  process.exit(2);
}

const isWin = process.platform === 'win32';
const niceLevel = parseInt(process.env.AGLIT_LOW_RESOURCE_NICE || '18', 10);
const alreadyActive = process.env.AGLIT_LOW_RESOURCE_ACTIVE === '1';
const throttleEnabled =
  !isWin && !alreadyActive && process.env.AGLIT_LOW_RESOURCE_THROTTLE !== '0';
const runMs = Math.max(
  100,
  parseInt(
    process.env.AGLIT_LOW_RESOURCE_RUN_MS || process.env.AGLIT_LOW_RESOURCE_HIGH_RUN_MS || '500',
    10
  )
);
const pauseMs = Math.max(
  250,
  parseInt(
    process.env.AGLIT_LOW_RESOURCE_PAUSE_MS ||
      process.env.AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS ||
      '1500',
    10
  )
);
const signalMode = process.env.AGLIT_LOW_RESOURCE_SIGNAL_MODE || 'process-group';

function quoteForShell(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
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
  const priorityPrefix = `exec nice -n ${niceLevel} sh -c ${quoteForShell(commandLine)}`;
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

let childExited = false;
const throttleTimers = new Set();

function clearThrottleTimers() {
  for (const timer of throttleTimers) {
    clearTimeout(timer);
  }
  throttleTimers.clear();
}

function scheduleTimer(callback, delay) {
  const timer = setTimeout(() => {
    throttleTimers.delete(timer);
    callback();
  }, delay);
  throttleTimers.add(timer);
}

function signalChild(signal) {
  if (childExited || !child.pid || isWin) {
    return;
  }
  try {
    if (signalMode === 'process') {
      process.kill(child.pid, signal);
    } else {
      process.kill(-child.pid, signal);
    }
  } catch {
    // The child may have exited between timer scheduling and signal delivery.
  }
}

function scheduleThrottleCycle() {
  if (!throttleEnabled || childExited) {
    return;
  }
  scheduleTimer(() => {
    signalChild('SIGSTOP');
    scheduleTimer(() => {
      signalChild('SIGCONT');
      scheduleThrottleCycle();
    }, pauseMs);
  }, runMs);
}

scheduleThrottleCycle();

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    clearThrottleTimers();
    signalChild('SIGCONT');
    const signalNumber = os.constants.signals?.[signal] || 1;
    process.exit(128 + signalNumber);
  });
}

child.on('exit', (code, signal) => {
  childExited = true;
  clearThrottleTimers();
  if (signal) {
    const signalNumber = os.constants.signals?.[signal] || 1;
    process.exit(128 + signalNumber);
  }
  process.exit(code ?? 1);
});

child.on('error', error => {
  console.error(`[low-resource-run] Failed to start child: ${error.message}`);
  process.exit(1);
});
