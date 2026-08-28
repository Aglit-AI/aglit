#!/usr/bin/env node
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const argv = process.argv.slice(2);
const separator = argv.indexOf('--');
if (separator < 0 || separator === argv.length - 1) {
  console.error(
    'Usage: with-heavy-deploy-lease.js [--label name] [--wait-ms ms] -- command [args]'
  );
  process.exit(2);
}

function option(name, fallback) {
  const index = argv.indexOf(name);
  return index >= 0 && index + 1 < separator ? argv[index + 1] : fallback;
}

const label = option('--label', 'heavy-deploy');
const waitMs = Number(option('--wait-ms', process.env.AGLIT_HEAVY_DEPLOY_WAIT_MS || 7200000));
const staleMs = Number(process.env.AGLIT_HEAVY_DEPLOY_STALE_MS || 21600000);
const pollMs = Math.max(100, Number(process.env.AGLIT_HEAVY_DEPLOY_POLL_MS || 5000));
const heartbeatMs = Math.max(500, Number(process.env.AGLIT_HEAVY_DEPLOY_HEARTBEAT_MS || 15000));
const command = argv[separator + 1];
const commandArgs = argv.slice(separator + 2);
const deployRoot = process.env.AGLIT_DEPLOY_WORK_DIR
  ? path.resolve(process.env.AGLIT_DEPLOY_WORK_DIR)
  : path.join(os.homedir(), '.aglit-ai', 'deploy', 'aglit-ai');

function leaseFamily(rawLabel) {
  const normalized =
    String(rawLabel || 'heavy-deploy')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'heavy-deploy';
  // Desktop packaging, Public API worker deploys, and iOS review are independent
  // ship paths. Serialize within a family so two wrangler or two managed-desktop
  // rollouts cannot race, but never block Public API behind Windows packaging.
  if (normalized.startsWith('desktop')) return 'desktop';
  if (normalized.startsWith('public-api')) return 'public-api';
  if (normalized.startsWith('ios')) return 'ios';
  return normalized;
}

const family = leaseFamily(label);
const leaseDir = path.join(deployRoot, '.deploy-locks', `${family}.lease`);
const ownerPath = path.join(leaseDir, 'owner.json');
let ownsLease = false;
let child;
let heartbeat;
let releaseMonitor;
let releaseSignalPath;
let priorityRefresh;

function processExists(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function readOwner() {
  try {
    return JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
  } catch {
    return null;
  }
}

function writeOwner(owner) {
  const temporary = `${ownerPath}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(owner, null, 2)}\n`);
  fs.renameSync(temporary, ownerPath);
}

function release() {
  if (!ownsLease) return;
  ownsLease = false;
  clearInterval(heartbeat);
  clearInterval(releaseMonitor);
  const owner = readOwner();
  if (!owner || owner.pid === process.pid) {
    fs.rmSync(leaseDir, { recursive: true, force: true });
  }
  if (releaseSignalPath) {
    fs.rmSync(releaseSignalPath, { force: true });
  }
  console.log(`[HeavyDeployLease] Released ${label}.`);
}

function stopPriorityRefresh() {
  clearInterval(priorityRefresh);
  priorityRefresh = undefined;
}

function enforceManagedDeployProcessGroupPriority(rootPid, niceValue) {
  if (!Number.isInteger(rootPid) || rootPid <= 0 || process.platform !== 'darwin') return;
  // BSD renice treats `-n` as a relative increment. The child already starts at +10, so using
  // `-n 10` here compounded it to Darwin's +20 floor and starved builds behind Chrome. Pass the
  // desired priority positionally so every refresh is idempotently absolute.
  spawnSync('/usr/bin/renice', [String(niceValue), '-g', String(rootPid)], {
    stdio: 'ignore',
  });
}

function removeStaleLease() {
  const owner = readOwner();
  if (!owner) return;
  const heartbeatAt = Date.parse(owner.heartbeatAt || owner.startedAt || '');
  const expired = !Number.isFinite(heartbeatAt) || Date.now() - heartbeatAt > staleMs;
  if (!processExists(Number(owner.pid)) || expired) {
    console.warn(
      `[HeavyDeployLease] Removing stale ${owner.label || 'unknown'} lease (pid=${owner.pid}).`
    );
    fs.rmSync(leaseDir, { recursive: true, force: true });
  }
}

async function acquire() {
  fs.mkdirSync(path.dirname(leaseDir), { recursive: true });
  const inheritedOwnerPid = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
  const inheritedOwner = readOwner();
  if (
    Number.isInteger(inheritedOwnerPid) &&
    inheritedOwnerPid > 0 &&
    inheritedOwner?.pid === inheritedOwnerPid &&
    processExists(inheritedOwnerPid) &&
    leaseFamily(inheritedOwner.label) === family
  ) {
    console.log(
      `[HeavyDeployLease] Reusing ancestor ${inheritedOwner.label || 'heavy-deploy'} lease for ${label}.`
    );
    return;
  }
  const deadline = Date.now() + Math.max(0, waitMs);
  let reportedOwner = '';
  for (;;) {
    try {
      fs.mkdirSync(leaseDir);
      const now = new Date().toISOString();
      writeOwner({
        pid: process.pid,
        label,
        family,
        hostname: os.hostname(),
        cwd: process.cwd(),
        startedAt: now,
        heartbeatAt: now,
      });
      ownsLease = true;
      releaseSignalPath = path.join(
        path.dirname(leaseDir),
        `heavy-deploy-release-${process.pid}.signal`
      );
      fs.rmSync(releaseSignalPath, { force: true });
      heartbeat = setInterval(() => {
        const owner = readOwner();
        if (ownsLease && owner?.pid === process.pid) {
          writeOwner({ ...owner, heartbeatAt: new Date().toISOString() });
        }
      }, heartbeatMs);
      heartbeat.unref?.();
      releaseMonitor = setInterval(
        () => {
          if (ownsLease && releaseSignalPath && fs.existsSync(releaseSignalPath)) {
            console.log(`[HeavyDeployLease] ${label} requested release after local heavy work.`);
            release();
          }
        },
        Math.min(500, pollMs)
      );
      releaseMonitor.unref?.();
      console.log(`[HeavyDeployLease] Acquired ${label} (family=${family}): ${leaseDir}`);
      return;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      removeStaleLease();
      if (!fs.existsSync(leaseDir)) continue;
      const owner = readOwner();
      const summary = owner
        ? `${owner.label || 'unknown'} pid=${owner.pid || 'unknown'}`
        : 'initializing deploy';
      if (summary !== reportedOwner) {
        console.log(`[HeavyDeployLease] ${label} queued behind ${summary}.`);
        reportedOwner = summary;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting behind ${summary}.`);
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
  }
}

function terminate(signal) {
  if (child?.pid) {
    try {
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {}
    }
  }
  release();
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

process.on('SIGINT', () => terminate('SIGINT'));
process.on('SIGTERM', () => terminate('SIGTERM'));
process.on('exit', release);

async function main() {
  await acquire();
  const lowerManagedDesktopPriority =
    process.platform === 'darwin' &&
    label.startsWith('desktop-managed') &&
    fs.existsSync('/usr/bin/nice');
  const childCommand = lowerManagedDesktopPriority ? '/usr/bin/nice' : command;
  // Keep managed builds below the serving generation without starving them completely when
  // Chrome, WindowServer, and task providers are busy. nice +20 can leave short compiler/schema
  // probes in an uninterruptible/starved state for many minutes, which turns a delta rollout into
  // an apparent hang. +10 preserves background priority while guaranteeing useful progress.
  const managedDeployNice = 10;
  const childArgs = lowerManagedDesktopPriority
    ? ['-n', '10', command, ...commandArgs]
    : commandArgs;
  if (lowerManagedDesktopPriority) {
    console.log(`[HeavyDeployLease] Launching ${label} at nice +10.`);
  }
  child = spawn(childCommand, childArgs, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID:
        process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID || String(process.pid),
      ...(ownsLease && releaseSignalPath
        ? { AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH: releaseSignalPath }
        : {}),
    },
    stdio: 'inherit',
    detached: process.platform !== 'win32',
    shell: process.platform === 'win32',
  });
  if (lowerManagedDesktopPriority && child.pid) {
    // `/usr/bin/nice -n 10` performs the launch demotion. Setting the wrapper process to +10 here
    // races with its exec: when setPriority wins first, nice applies another +10 and strands the
    // deploy at Darwin's +20 floor. Let the wrapper establish +10 exactly once.
    // Build tools can explicitly reset their own nice value after launch. The
    // deploy is detached into its own process group, so periodically applying
    // an absolute lower priority to that group keeps every late descendant
    // below the serving generation without requiring privileged negative nice.
    enforceManagedDeployProcessGroupPriority(child.pid, managedDeployNice);
    priorityRefresh = setInterval(
      () => enforceManagedDeployProcessGroupPriority(child.pid, managedDeployNice),
      2_000
    );
    priorityRefresh.unref?.();
    console.log(
      `[HeavyDeployLease] Enforcing ${label} process-group nice +${managedDeployNice} (pgid=${child.pid}).`
    );
  }
  child.once('error', error => {
    console.error(`[HeavyDeployLease] Failed to start ${label}: ${error.message}`);
    stopPriorityRefresh();
    release();
    process.exitCode = 1;
  });
  child.once('exit', (code, signal) => {
    stopPriorityRefresh();
    release();
    if (signal) process.kill(process.pid, signal);
    else process.exitCode = Number.isInteger(code) ? code : 1;
  });
}

main().catch(error => {
  console.error(`[HeavyDeployLease] ${error.message}`);
  release();
  process.exitCode = 1;
});
