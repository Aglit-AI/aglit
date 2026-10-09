#!/usr/bin/env node

const { spawn } = require('child_process');
const { execFile } = require('child_process');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const { evaluateMemoryPressure, sampleMemoryPressure } = require('./resource-pressure');
const { getCpuWorkCapacity } = require('./cpu-work-capacity');

const separatorIndex = process.argv.indexOf('--');
const commandArgs =
  separatorIndex >= 0 ? process.argv.slice(separatorIndex + 1) : process.argv.slice(2);

if (commandArgs.length === 0) {
  console.error(
    'Usage: low-resource-run.js -- <command> [args...] (runs command at lower priority)'
  );
  process.exit(2);
}

const isWin = process.platform === 'win32';
// Keep background builds below serving processes without starving short compiler and schema
// steps indefinitely when Chrome, WindowServer, and task providers are active.
const niceLevel = parseInt(process.env.AGLIT_LOW_RESOURCE_NICE || '20', 10);
const alreadyActive = process.env.AGLIT_LOW_RESOURCE_ACTIVE === '1';
// Lowered priority does not imply a parent owns the finite-work queue.
const inheritedFiniteWorkLease = process.env.AGLIT_LOW_RESOURCE_LEASE_HELD === '1';

function shouldSerializeCommand(args) {
  if (process.env.AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT === '1') return false;
  if (process.env.AGLIT_LOW_RESOURCE_SERIALIZE === '0') return false;
  if (process.env.AGLIT_LOW_RESOURCE_SERIALIZE === '1') return true;

  const command = args.join(' ').toLowerCase();
  // Development servers intentionally coexist and must never hold the finite-work lease forever.
  if (
    /(^|[\s:])(dev|watch|serve)(?=[:\s]|$)/.test(command) ||
    /run-public-api-stack\.sh|metro-only|test:watch/.test(command)
  ) {
    return false;
  }
  if (/(?:^|[/\\])(?:run-commit-typecheck|run-prebuild)\.js(?:\s|$)/.test(command)) return true;
  if (/(?:^|[/\\])git(?:\s+-c\s+\S+|\s+-C\s+\S+)*\s+(?:worktree\s+add|reset\s+--hard|add\s+(?:-u|--all|\.)|gc|repack|clone)(?:\s|$)/.test(command)) return true;
  return /(^|[\s:/])(jest|vitest|mocha|tsc|prettier|eslint|xcodebuild|gradle)(?=[\s:]|$)|(^|[\s:])(build|test|type-check|typecheck|lint|format|deploy)(?=[:\s]|$)/.test(
    command
  );
}

function pidIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function acquireFiniteWorkLease() {
  if (inheritedFiniteWorkLease || !shouldSerializeCommand(commandArgs)) return null;

  // The VM's worktrees share one CPU budget. A checkout-relative lock let every
  // agent run a full test/build at once even though they used the same machine.
  const lockRoot = process.env.AGLIT_LOW_RESOURCE_LOCK_ROOT || os.tmpdir();
  const lockPrefix = `aglit-low-resource-${os.userInfo().uid}`;
  const waitNoticeMs = Math.max(
    1_000,
    Number.parseInt(
      process.env.AGLIT_LOW_RESOURCE_WAIT_NOTICE_MS ||
        process.env.AGLIT_LOW_RESOURCE_LOCK_TIMEOUT_MS ||
        '30000',
      10
    )
  );
  const reserveWaitMs = Math.max(
    0,
    Number.parseInt(process.env.AGLIT_LOW_RESOURCE_CPU_RESERVE_WAIT_MS || '15000', 10)
  );
  const reserveDeadline = Date.now() + reserveWaitMs;
  const admissionIdlePercent = 20 + 100 / Math.max(1, os.cpus().length);
  let nextWaitNoticeAt = Date.now() + waitNoticeMs;
  let announcedWait = false;
  let announcedReserve = false;
  let memoryWaitStartedAt = null;
  const memoryWaitMs = Math.max(0, Number(process.env.AGLIT_LOW_RESOURCE_MEMORY_WAIT_MS) || 30000);

  fs.mkdirSync(lockRoot, { recursive: true });
  for (;;) {
    const capacity = await getCpuWorkCapacity();
    if (capacity.memoryBlocked) {
      if (memoryWaitStartedAt === null) {
        memoryWaitStartedAt = Date.now();
        console.error(`[low-resource-run] Waiting for memory headroom: available=${capacity.availableMemoryMb}MB, required=${capacity.requiredMemoryMb}MB (runtime reserve plus build budget).`);
      }
      if (Date.now() - memoryWaitStartedAt >= memoryWaitMs) {
        const error = new Error('Build admission stopped: insufficient memory headroom. No child was started; retry after pressure falls.');
        error.exitCode = 75;
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
      continue;
    }
    memoryWaitStartedAt = null;

    if (capacity.idlePercent < admissionIdlePercent && Date.now() < reserveDeadline) {
      if (!announcedReserve) {
        console.error(
          `[low-resource-run] CPU idle ${capacity.idlePercent.toFixed(0)}% below ` +
            `${admissionIdlePercent.toFixed(0)}% admission headroom (20% reserve plus one worker); ` +
            'waiting briefly before starting finite work.'
        );
        announcedReserve = true;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
      continue;
    }
    let ownerPid = null;
    let activeSlots = 0;
    for (let slot = 0; slot < 2; slot += 1) {
      const lockPath = path.join(lockRoot, `${lockPrefix}-${slot}.lock`);
      const ownerPath = path.join(lockPath, 'owner.json');
      if (!fs.existsSync(lockPath)) continue;
      let slotOwnerPid = null;
      try {
        slotOwnerPid = Number.parseInt(JSON.parse(fs.readFileSync(ownerPath, 'utf8')).pid, 10);
      } catch {
        // A fresh incomplete lock belongs to the process still writing its metadata.
      }
      let lockAgeMs = 0;
      try {
        lockAgeMs = Date.now() - fs.statSync(lockPath).mtimeMs;
      } catch {
        continue;
      }
      if ((!slotOwnerPid && lockAgeMs > 5_000) || (slotOwnerPid && !pidIsAlive(slotOwnerPid))) {
        fs.rmSync(lockPath, { recursive: true, force: true });
      } else {
        activeSlots += 1;
        ownerPid = slotOwnerPid || ownerPid;
      }
    }
    if (activeSlots < capacity.finiteWorkSlots) {
      for (let slot = 0; slot < capacity.finiteWorkSlots; slot += 1) {
        const lockPath = path.join(lockRoot, `${lockPrefix}-${slot}.lock`);
        const ownerPath = path.join(lockPath, 'owner.json');
        try {
          fs.mkdirSync(lockPath);
          fs.writeFileSync(
            ownerPath,
            JSON.stringify({
              pid: process.pid,
              startedAt: new Date().toISOString(),
              command: commandArgs,
            })
          );
          return { lockPath, ownerPath };
        } catch (error) {
          if (error?.code !== 'EEXIST') throw error;
        }
      }
    }
    if (!announcedWait) {
      console.error(
        `[low-resource-run] Waiting for finite-work lease held by pid ${ownerPid || 'starting'} ` +
          `(CPU idle ${capacity.idlePercent.toFixed(0)}%, slots ${capacity.finiteWorkSlots}); ` +
          'ordinary work can continue.'
      );
      announcedWait = true;
    }
    if (Date.now() >= nextWaitNoticeAt) {
      console.error(
        '[low-resource-run] Still queued for the shared CPU budget; the current job remains active.'
      );
      nextWaitNoticeAt = Date.now() + waitNoticeMs;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

function releaseFiniteWorkLease(lease) {
  if (!lease) return;
  try {
    const owner = JSON.parse(fs.readFileSync(lease.ownerPath, 'utf8'));
    if (owner.pid !== process.pid) return;
  } catch {
    return;
  }
  fs.rmSync(lease.lockPath, { recursive: true, force: true });
}

async function start() {
const finiteWorkLease = await acquireFiniteWorkLease();
process.on('exit', () => releaseFiniteWorkLease(finiteWorkLease));
// This wrapper only lowers scheduling priority. Process-group suspension made unrelated runtime
// work appear frozen and could deadlock builds holding shared leases, so legacy throttle flags are
// intentionally ignored.
const throttleEnabled = false;
const alwaysYield = process.env.AGLIT_LOW_RESOURCE_ALWAYS_YIELD === '1';
const highRunMs = Math.max(50, parseInt(process.env.AGLIT_LOW_RESOURCE_HIGH_RUN_MS || '350', 10));
const highPauseMs = Math.max(
  50,
  parseInt(process.env.AGLIT_LOW_RESOURCE_HIGH_PAUSE_MS || '1400', 10)
);
const extremeRunMs = Math.max(
  50,
  parseInt(process.env.AGLIT_LOW_RESOURCE_EXTREME_RUN_MS || '200', 10)
);
const extremePauseMs = Math.max(
  50,
  parseInt(process.env.AGLIT_LOW_RESOURCE_EXTREME_PAUSE_MS || '2200', 10)
);
const highLoadRatio = Math.max(
  0.1,
  Number.parseFloat(process.env.AGLIT_LOW_RESOURCE_HIGH_LOAD_RATIO || '0.75')
);
const extremeLoadRatio = Math.max(
  highLoadRatio,
  Number.parseFloat(process.env.AGLIT_LOW_RESOURCE_EXTREME_LOAD_RATIO || '1')
);
const healthUrl = String(process.env.AGLIT_LOW_RESOURCE_HEALTH_URL || '').trim();
const healthPollMs = Math.max(
  500,
  parseInt(process.env.AGLIT_LOW_RESOURCE_HEALTH_POLL_MS || '2000', 10)
);
const healthTimeoutMs = Math.max(
  250,
  parseInt(process.env.AGLIT_LOW_RESOURCE_HEALTH_TIMEOUT_MS || '1500', 10)
);
const memoryGuardEnabled = !alreadyActive && process.env.AGLIT_LOW_RESOURCE_MEMORY_GUARD === '1';
const memoryThresholds = {
  minAvailableBytes:
    Math.max(0, Number.parseInt(process.env.AGLIT_LOW_RESOURCE_MIN_AVAILABLE_MB || '3072', 10)) *
    1024 ** 2,
  minAvailableRatio: Math.max(
    0,
    Number.parseFloat(process.env.AGLIT_LOW_RESOURCE_MIN_AVAILABLE_RATIO || '0.2')
  ),
  maxSwapRatio: Math.min(
    1,
    Math.max(0, Number.parseFloat(process.env.AGLIT_LOW_RESOURCE_MAX_SWAP_RATIO || '1'))
  ),
  hysteresisBytes:
    Math.max(0, Number.parseInt(process.env.AGLIT_LOW_RESOURCE_MEMORY_HYSTERESIS_MB || '512', 10)) *
    1024 ** 2,
  swapHysteresis: Math.max(
    0,
    Number.parseFloat(process.env.AGLIT_LOW_RESOURCE_SWAP_HYSTERESIS || '0.05')
  ),
};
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

function applyAbsoluteLowPriority() {
  if (isWin || alreadyActive) return;
  try {
    // nice(1) applies a relative increment. Managed runtimes may launch task providers at
    // nice=-20, so `nice -n 10` previously produced a build at nice=-10 and still starved the
    // browser. Set the wrapper itself to the absolute target before spawning; every descendant
    // (pnpm, Vite, esbuild, Xcode, git helpers) then inherits the same or a lower priority.
    os.setPriority(process.pid, niceLevel);
  } catch (error) {
    if (process.env.AGLIT_LOW_RESOURCE_DEBUG === '1') {
      console.error(
        `[low-resource-run] Failed to set absolute nice ${niceLevel}: ${error.message}`
      );
    }
  }
}

applyAbsoluteLowPriority();

let childCommand = commandArgs[0];
let childArgs = commandArgs.slice(1);

if (!isWin && !alreadyActive) {
  const commandLine = commandArgs.map(quoteForShell).join(' ');
  const taskPolicyAvailable = process.platform === 'darwin' && fs.existsSync('/usr/bin/taskpolicy');
  const priorityPrefix = taskPolicyAvailable
    ? `exec /usr/bin/taskpolicy -b /bin/sh -c ${quoteForShell(commandLine)}`
    : `exec /bin/sh -c ${quoteForShell(commandLine)}`;
  childCommand = '/bin/sh';
  childArgs = ['-c', priorityPrefix];
}

let memoryBlocked = false;
if (memoryGuardEnabled) {
  const admission = evaluateMemoryPressure(sampleMemoryPressure(), memoryThresholds, false);
  memoryBlocked = admission.blocked;
  if (admission.blocked && process.env.AGLIT_LOW_RESOURCE_ALLOW_PRESSURE_BYPASS !== '1') {
    console.error(
      `[low-resource-run] Refusing to start under memory pressure (${admission.reasons.join(', ')}): ` +
        `available=${Math.round(admission.availableBytes / 1024 ** 2)}MB ` +
        `availableRatio=${admission.availableRatio.toFixed(3)} swapRatio=${admission.swapRatio.toFixed(3)}. ` +
        'Set AGLIT_LOW_RESOURCE_ALLOW_PRESSURE_BYPASS=1 only for an audited emergency override.'
    );
    process.exit(75);
  }
}

const child = spawn(childCommand, childArgs, {
  stdio: 'inherit',
  detached: !isWin && !alreadyActive,
  env: {
    ...process.env,
    AGLIT_LOW_RESOURCE_ACTIVE: '1',
    AGLIT_LOW_RESOURCE_LEASE_HELD: inheritedFiniteWorkLease || finiteWorkLease ? '1' : '0',
    NX_DAEMON: process.env.NX_DAEMON || 'false',
    // Keep Go-based build tools such as esbuild from fanning out across every
    // VM core. This preserves minification while leaving interactive runtime
    // processes responsive. Callers can explicitly raise the build-only cap.
    GOMAXPROCS: process.env.AGLIT_LOW_RESOURCE_GO_MAX_PROCS || process.env.GOMAXPROCS || '1',
    RAYON_NUM_THREADS: process.env.RAYON_NUM_THREADS || '1',
    UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || '1',
  },
});

// The workload uses its own process group so normal signals can reach every compiler/test child.
// Detached groups otherwise survive if this wrapper is killed abruptly (for example, when a tool
// session or terminal owner disappears). A separately detached watchdog binds that group to this
// exact parent process and tears it down even when this wrapper cannot run its signal handlers.
let ownerWatchdog = null;
if (!isWin && !alreadyActive && child.pid) {
  ownerWatchdog = spawn(
    process.execPath,
    [require.resolve('./process-owner-watchdog'), String(process.pid), String(child.pid)],
    { stdio: 'ignore', detached: true }
  );
  ownerWatchdog.unref();
}

if (!alreadyActive) {
  reniceGroup(child.pid, niceLevel);
}

let childExited = false;
let governorTimer = null;
let childStopped = false;
let healthBlocked = false;
let healthGuardArmed = false;
let healthProbeTimer = null;

function signalChildGroup(signal) {
  if (!child.pid) {
    return;
  }
  if (isWin || alreadyActive) {
    try {
      child.kill(signal);
    } catch (error) {
      if (error?.code !== 'ESRCH' && process.env.AGLIT_LOW_RESOURCE_DEBUG === '1') {
        console.error(`[low-resource-run] Failed to send ${signal} to child: ${error.message}`);
      }
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error?.code !== 'ESRCH' && process.env.AGLIT_LOW_RESOURCE_DEBUG === '1') {
      console.error(
        `[low-resource-run] Failed to send ${signal} to process group ${child.pid}: ${error.message}`
      );
    }
  }
}

function scheduleGovernorRun() {
  if (!throttleEnabled || childExited) {
    return;
  }
  if (healthBlocked) {
    // Degraded app health must throttle background work, never freeze it forever. The previous
    // branch left the process group in SIGSTOP until health recovered; if the health endpoint
    // depended on the pending deploy, that formed a permanent deadlock. Give the low-priority
    // group a short execution pulse, then yield again while the health guard remains blocked.
    if (childStopped) {
      signalChildGroup('SIGCONT');
      childStopped = false;
    }
    governorTimer = setTimeout(() => {
      if (childExited) {
        return;
      }
      signalChildGroup('SIGSTOP');
      childStopped = true;
      governorTimer = setTimeout(scheduleGovernorRun, extremePauseMs);
      governorTimer.unref?.();
    }, extremeRunMs);
    governorTimer.unref?.();
    return;
  }
  const cpuCount = Math.max(1, os.cpus().length);
  const loadRatio = os.loadavg()[0] / cpuCount;
  let memoryExtreme = false;
  if (memoryGuardEnabled) {
    const previousMemoryBlocked = memoryBlocked;
    const pressure = evaluateMemoryPressure(
      sampleMemoryPressure(),
      memoryThresholds,
      previousMemoryBlocked
    );
    memoryBlocked = pressure.blocked;
    memoryExtreme = pressure.extreme;
    if (previousMemoryBlocked !== memoryBlocked && process.env.AGLIT_LOW_RESOURCE_DEBUG === '1') {
      console.error(
        `[low-resource-run] Memory pressure ${memoryBlocked ? 'blocked' : 'cleared'}: ` +
          `${pressure.reasons.join(', ') || 'reserve restored'}`
      );
    }
  }
  const extreme = memoryExtreme || loadRatio >= extremeLoadRatio;
  const shouldYield = memoryBlocked || alwaysYield || loadRatio >= highLoadRatio;
  if (!shouldYield) {
    if (childStopped) {
      signalChildGroup('SIGCONT');
      childStopped = false;
    }
    governorTimer = setTimeout(scheduleGovernorRun, 500);
    governorTimer.unref?.();
    return;
  }
  if (childStopped) {
    signalChildGroup('SIGCONT');
    childStopped = false;
  }
  const runMs = extreme ? extremeRunMs : highRunMs;
  const pauseMs = extreme ? extremePauseMs : highPauseMs;
  governorTimer = setTimeout(() => {
    if (childExited) {
      return;
    }
    signalChildGroup('SIGSTOP');
    childStopped = true;
    governorTimer = setTimeout(scheduleGovernorRun, pauseMs);
    governorTimer.unref?.();
  }, runMs);
  governorTimer.unref?.();
}

scheduleGovernorRun();

function scheduleHealthProbe(delayMs = healthPollMs) {
  if (!healthUrl || childExited) {
    return;
  }
  healthProbeTimer = setTimeout(() => {
    let parsed;
    try {
      parsed = new URL(healthUrl);
    } catch {
      return;
    }
    const transport = parsed.protocol === 'https:' ? https : http;
    const request = transport.get(parsed, response => {
      response.resume();
      const healthy = response.statusCode >= 200 && response.statusCode < 300;
      if (healthy) {
        healthGuardArmed = true;
        healthBlocked = false;
      } else if (healthGuardArmed) {
        healthBlocked = true;
      }
      scheduleHealthProbe();
    });
    request.setTimeout(healthTimeoutMs, () => request.destroy(new Error('health timeout')));
    request.on('error', () => {
      if (healthGuardArmed) {
        healthBlocked = true;
      }
      scheduleHealthProbe();
    });
  }, delayMs);
  healthProbeTimer.unref?.();
}

scheduleHealthProbe(0);

let shutdownSignal = null;
let forcedShutdownTimer = null;

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (shutdownSignal) {
      return;
    }
    shutdownSignal = signal;
    if (governorTimer) {
      clearTimeout(governorTimer);
    }
    if (healthProbeTimer) {
      clearTimeout(healthProbeTimer);
    }
    if (childStopped) {
      signalChildGroup('SIGCONT');
      childStopped = false;
    }
    signalChildGroup(signal);
    forcedShutdownTimer = setTimeout(() => {
      signalChildGroup('SIGKILL');
      const signalNumber = os.constants.signals?.[signal] || 1;
      process.exit(128 + signalNumber);
    }, 5_000);
  });
}

child.on('exit', (code, signal) => {
  childExited = true;
  if (forcedShutdownTimer) {
    clearTimeout(forcedShutdownTimer);
  }
  if (governorTimer) {
    clearTimeout(governorTimer);
  }
  if (healthProbeTimer) {
    clearTimeout(healthProbeTimer);
  }
  if (childStopped) {
    signalChildGroup('SIGCONT');
    childStopped = false;
  }
  if (ownerWatchdog?.pid) {
    try {
      ownerWatchdog.kill('SIGTERM');
    } catch {
      // The watchdog exits independently when the owned group disappears.
    }
  }
  const terminalSignal = shutdownSignal || signal;
  if (terminalSignal) {
    const signalNumber = os.constants.signals?.[terminalSignal] || 1;
    process.exit(128 + signalNumber);
  }
  process.exit(code ?? 1);
});

child.on('error', error => {
  console.error(`[low-resource-run] Failed to start child: ${error.message}`);
  process.exit(1);
});
}

start().catch(error => {
  console.error(`[low-resource-run] Failed to start: ${error.message}`);
  process.exit(error.exitCode || 1);
});
