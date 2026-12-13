#!/usr/bin/env node
'use strict';

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const diskAdmission = require('./heavy-deploy-lease-disk-admission.cjs');
const { randomUUID } = require('crypto');

const argv = process.argv.slice(2);
const separator = argv.indexOf('--');
if (separator < 0 || separator === argv.length - 1) {
  console.error(
    'Usage: with-heavy-deploy-lease.js [--label name] [--wait-ms ms] [--maintenance-script deploy.js] [--disk-mode allocating|maintenance] [--disk-floor disabled] [--disk-allowance-bytes bytes] [--disk-output-root absolute-path] -- command [args]'
  );
  process.exit(2);
}

function option(name, fallback) {
  const index = argv.indexOf(name);
  return index >= 0 && index + 1 < separator ? argv[index + 1] : fallback;
}

const label = option('--label', 'heavy-deploy');
// Finite retention needs enough scheduling time to run its safety inventory.
// Keep POSIX maintenance nice=15 and build PRIORITY_LOW; retain Windows caller priority.
const finiteWorktreeMaintenance = ['pipeline-merged-worktree-retention', 'pipeline-merged-worktree-install'].includes(label);
const maintenanceRuntimeMs = 20 * 60 * 1000;
let maintenanceTimer;
let maintenanceDeadlineMs;

const maintenanceScript = option('--maintenance-script', '');
const waitMs = Number(option('--wait-ms', process.env.AGLIT_HEAVY_DEPLOY_WAIT_MS || 7200000));
const pollMs = Math.max(100, Number(process.env.AGLIT_HEAVY_DEPLOY_POLL_MS || 5000));
const heartbeatMs = Math.max(500, Number(process.env.AGLIT_HEAVY_DEPLOY_HEARTBEAT_MS || 15000));
const command = argv[separator + 1];
const commandArgs = argv.slice(separator + 2);
// Only the Package CD coordinator can request a cooperative stop. Its admitted
// workers retain their native command guards and drain before this lease ends.
const dispatchStopFile = option('--dispatch-stop-file', '');
let dispatchDraining = false;
if (dispatchStopFile) {
  const id = path.basename(path.dirname(dispatchStopFile));
  const reserved = commandArgs.indexOf('--dispatch-reserved');
  const parent = fs.lstatSync(path.dirname(dispatchStopFile));
  if (label !== 'package-cd-dispatch' || !path.isAbsolute(dispatchStopFile) ||
      path.resolve(dispatchStopFile) !== dispatchStopFile || path.basename(dispatchStopFile) !== 'stop' ||
      path.basename(path.dirname(path.dirname(dispatchStopFile))) !== 'dispatch-reservations' ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ||
      command !== process.execPath || commandArgs[0] !== path.resolve(__dirname, '../../packages/pipeline-app/scripts/package-cd.cjs') ||
      reserved < 0 || commandArgs[reserved + 1] !== id || !parent.isDirectory() || parent.isSymbolicLink() ||
      fs.realpathSync(path.dirname(dispatchStopFile)) !== path.dirname(dispatchStopFile) ||
      typeof process.getuid !== 'function' || parent.uid !== process.getuid() || parent.mode & 0o077) {
    throw new Error('Original private Package CD dispatch stop binding required');
  }
}
function dispatchStopRequested() {
  if (!dispatchStopFile) return false;
  try {
    const file = fs.lstatSync(dispatchStopFile);
    if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1 || file.uid !== process.getuid() || file.mode & 0o077 || file.size > 32) throw new Error('Invalid dispatch stop marker');
    return true;
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
function requestDispatchDrain() {
  dispatchDraining = true;
  try { fs.writeFileSync(dispatchStopFile, 'stop\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    let known = false;
    try { known = error.code === 'EEXIST' && dispatchStopRequested(); } catch {}
    if (!known) console.error('[HeavyDeployLease] Dispatch stop marker unavailable; preserving admitted work until it closes.');
  }
  console.log('[HeavyDeployLease] Package CD drain requested; retaining process custody until admitted work closes.');
}
function leaseFamily() {
  // Nested wrappers retain the original invocation custody.
  // The child may release its record after owned native work closes.
  return 'build';
}

const family = leaseFamily(label);
// Records prove source/process custody; independent build commands never share
// an admission mutex. Destructive maintenance retains its separate global mutex.
const inheritedRoot = process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT;
const globalRoot = path.join(os.homedir(), '.aglit-ai', 'deploy', 'aglit-ai', '.deploy-locks');
const maintenanceCommands = new Set(['pipeline-automatic-retention.cjs', 'pipeline-controller-maintenance.cjs',
  'pipeline-share-git-objects.cjs', 'pipeline-share-git-objects.py', 'share-registered-generated-inputs.py',
  'retire-legacy-ios-modules.cjs', 'retire-legacy-ios-modules.py', 'checkpointed-mike-native-adapter.cjs',
  'install-worktree-retention.py']);
const maintenanceMutex = finiteWorktreeMaintenance || /retention|^pipeline-cleanup-/.test(label) ||
  label === 'deploy-startup-cleanup' || commandArgs.includes('--cleanup-only') ||
  commandArgs.some(arg => maintenanceCommands.has(path.basename(arg)));
const sharedLeaseRoot = inheritedRoot && ['build-invocations', 'pipeline-builds'].includes(path.basename(path.dirname(inheritedRoot)))
  ? path.dirname(path.dirname(inheritedRoot)) : inheritedRoot || globalRoot;
const inheritedOwnerPid = Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID);
let inheritedLease = false;
if (inheritedRoot && Number.isInteger(inheritedOwnerPid) && inheritedOwnerPid > 1) {
  try {
    const owner = JSON.parse(fs.readFileSync(path.join(inheritedRoot, 'build.lease/owner.json'), 'utf8'));
    inheritedLease = owner.pid === inheritedOwnerPid && owner.family === family && processExists(inheritedOwnerPid) &&
      processIsAncestor(inheritedOwnerPid) &&
      (!maintenanceMutex || inheritedRoot === sharedLeaseRoot);
  } catch { /* A stale inherited selector does not own a new invocation. */ }
}
const pipelineBuild = label.match(/^pipeline-(?:build|resource|host|runtime-build)-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/);
const leaseRoot = inheritedLease ? inheritedRoot : maintenanceMutex ? sharedLeaseRoot : pipelineBuild
  ? path.join(sharedLeaseRoot, 'pipeline-builds', pipelineBuild[1])
  : path.join(sharedLeaseRoot, 'build-invocations', randomUUID());
if (!path.isAbsolute(leaseRoot)) throw new Error('Heavy deploy lock root must be absolute');
const leaseDir = path.join(leaseRoot, `${family}.lease`);
const ownerPath = path.join(leaseDir, 'owner.json');
// Native Windows admission holds and verifies owner.json across its inspection.
// Keep that ownership record immutable; liveness updates use a separate file.
const heartbeatPath = process.platform === 'win32'
  ? path.join(leaseDir, 'heartbeat.json') : ownerPath;
let ownsLease = false;
let child;
let heartbeat;
let releaseMonitor;
let releaseSignalPath;
let stopping = false;
let shutdownMonitor;
let killTimer;
let windowsTreeStopped = false;
let dispatchExitMonitor;
let androidCompilerCustody;

function processExists(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function processIsAncestor(expected) {
  try {
    if (process.platform === 'win32') {
      const script = `$ErrorActionPreference='Stop';
$taskRows=@(Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId FROM Win32_Process' -ErrorAction Stop);
if($taskRows.Count -lt 1 -or $taskRows.Count -gt 20000){exit 1};
$taskParents=@{};
foreach($taskRow in $taskRows){
 $taskId=$taskRow.ProcessId;$taskParentId=$taskRow.ParentProcessId;
 if(($taskId -isnot [int] -and $taskId -isnot [long] -and $taskId -isnot [uint32]) -or ($taskParentId -isnot [int] -and $taskParentId -isnot [long] -and $taskParentId -isnot [uint32])){exit 1};
 $taskId=[long]$taskId;$taskParentId=[long]$taskParentId;
 if($taskId -lt 0 -or $taskId -gt 4294967295 -or $taskParentId -lt 0 -or $taskParentId -gt 4294967295 -or $taskParents.ContainsKey($taskId)){exit 1};
 $taskParents[$taskId]=$taskParentId;
};
$taskAncestorPid=[long]${process.ppid};$taskSeen=@{};
for($taskDepth=0;$taskDepth -lt 64 -and $taskAncestorPid -gt 0;$taskDepth++){
 if(!$taskParents.ContainsKey($taskAncestorPid) -or $taskSeen.ContainsKey($taskAncestorPid)){exit 1};
 if($taskAncestorPid -eq ${expected}){Write-Output 'ancestor';exit 0};
 $taskSeen[$taskAncestorPid]=$true;$taskAncestorPid=$taskParents[$taskAncestorPid];
};exit 1`;
      return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', timeout: 10000, maxBuffer: 4096, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim() === 'ancestor';
    }
    let candidate = process.ppid;
    const seen = new Set();
    for (let count = 0; count < 64 && candidate > 1 && !seen.has(candidate); count++) {
      if (candidate === expected) return true;
      seen.add(candidate);
      const parent = execFileSync('/bin/ps', ['-p', String(candidate), '-o', 'ppid='],
        { encoding: 'utf8', timeout: 5000, maxBuffer: 64, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      if (!/^[1-9]\d*$/.test(parent)) return false;
      candidate = Number(parent);
    }
  } catch { /* Unknown ownership never licenses shared maintenance. */ }
  return false;
}

function readOwner() {
  try {
    return JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
  } catch {
    return null;
  }
}

function writeOwner(owner, destination = ownerPath) {
  const temporary = `${destination}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(owner, null, 2)}\n`);
  const deadline = Date.now() + 2000;
  let retries = 0;
  for (;;) {
    try {
      fs.renameSync(temporary, destination);
      if (retries) console.warn('[HeavyDeployLease] Retried transient Windows heartbeat replacement.');
      return;
    } catch (error) {
      // Keep atomic replacement and bounded retry for transient Windows sharing errors.
      // A heartbeat may never continue after this exact ownership record changes.
      if (process.platform !== 'win32' || !ownsLease ||
          !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || Date.now() >= deadline) throw error;
      const current = readOwner();
      if (current?.pid !== process.pid || current.family !== family ||
          current.startedAt !== owner.startedAt) throw error;
      retries += 1;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

function release() {
  clearTimeout(maintenanceTimer);
  if (!ownsLease) return;
  ownsLease = false;
  clearInterval(heartbeat);
  clearInterval(releaseMonitor);
  const owner = readOwner();
  if (owner?.pid === process.pid) {
    fs.rmSync(leaseDir, { recursive: true, force: true });
  }
  if (releaseSignalPath) {
    fs.rmSync(releaseSignalPath, { force: true });
  }
  if (!maintenanceMutex) {
    try { fs.rmdirSync(leaseRoot); } catch { /* Preserve any still-owned sibling record. */ }
  }
  console.log(`[HeavyDeployLease] Released ${label}.`);
}

function removeStaleLease() {
  const owner = readOwner();
  if (!owner) {
    // A crashed writer can leave an empty directory. Give an initializing owner
    // five seconds before recovering it, rather than queueing forever.
    if (Date.now() - fs.statSync(leaseDir).mtimeMs > 5000) {
      console.warn('[HeavyDeployLease] Removing abandoned initializing lease.');
      fs.rmSync(leaseDir, { recursive: true, force: true });
    }
    return;
  }
  // A live owner may be stopping its child after a failed heartbeat. Time alone
  // must not allow another build to overlap that still-running process group.
  if (!processExists(Number(owner.pid))) {
    console.warn(
      `[HeavyDeployLease] Removing stale ${owner.label || 'unknown'} lease (pid=${owner.pid}).`
    );
    fs.rmSync(leaseDir, { recursive: true, force: true });
  }
}

// Hold the lease so later heavy work queues behind this one, but do not start
// the build while this Mac is already saturated: chat workers and the serving
// runtime come first. The wait is bounded, so a busy machine delays builds and
// never blocks them.
const headroomWaitMs = Math.max(0, Number(process.env.AGLIT_HEAVY_DEPLOY_HEADROOM_WAIT_MS ?? 30 * 60 * 1000));
const maxLoadPerCpu = Number(process.env.AGLIT_HEAVY_DEPLOY_MAX_LOAD_PER_CPU || 3);
const minMemoryLevel = Number(process.env.AGLIT_HEAVY_DEPLOY_MIN_MEMORY_LEVEL || 20);
function machineState() {
  const limit = (os.cpus().length || 1) * maxLoadPerCpu;
  const load = os.loadavg()[1];
  let level = NaN;
  try {
    level = Number(execFileSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_level'], { encoding: 'utf8', timeout: 5000 }).trim());
  } catch {}
  const reason = load > limit ? 'load' : Number.isFinite(level) && level < minMemoryLevel ? 'memory' : '';
  const detail = `5-minute load ${load.toFixed(1)} (limit ${limit.toFixed(0)}), free memory ${Number.isFinite(level) ? level + '%' : 'unknown'} (floor ${minMemoryLevel}%)`;
  return { reason, detail };
}
// The web, API and Android builds can all wake on the same load sample.
// Yield to older live builds if their normal allowances would overlap ours.
// This is only a scheduling hint. The mandatory disk check still runs at spawn.
const competingBuilds = new Set(['mobile-pipeline-android', 'public-api-build', 'public-api-staging-build', 'web-app-build']);
function competingDiskWork(policy) {
  if (!competingBuilds.has(label) || policy.mode !== 'allocating' || policy.floorDisabled ||
      path.basename(path.dirname(leaseRoot)) !== 'build-invocations') return '';
  try {
    const stat = fs.statfsSync(os.homedir());
    const free = stat.bavail * stat.bsize;
    // If Desktop started staging first, give it room to finish. The updater
    // likewise defers new downloads while an Android preparation is live.
    if (label === 'mobile-pipeline-android' && free < 18e9) {
      try {
        const lock = path.join(os.homedir(), 'Library/Application Support/Aglit Computer Use (Staging)/updating.lock');
        const {pid} = JSON.parse(fs.readFileSync(lock, 'utf8'));
        if (processExists(pid)) return `disk: ${free} bytes free, sharing space with Desktop update`;
      } catch { /* The updater normally has no lock. */ }
    }
    const self = readOwner();
    if (self?.pid !== process.pid || !self.startedAt) return '';
    let needed = diskAdmission.RESERVE_BYTES + policy.allowanceBytes;
    const root = path.dirname(leaseRoot);
    for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory() || dir.name === path.basename(leaseRoot)) continue;
      let peer;
      try {
        peer = JSON.parse(fs.readFileSync(path.join(root, dir.name, 'build.lease', 'owner.json'), 'utf8'));
      } catch { continue; } // A sibling can finish during the scan.
      if (!competingBuilds.has(peer?.label) || peer.hostname !== self.hostname ||
          !(peer.startedAt < self.startedAt || (peer.startedAt === self.startedAt && peer.pid < self.pid)) ||
          !processExists(peer.pid)) continue;
      // Older Android owners did not report their allowance. Keep the APK
      // estimate for those runs and accept only the known bundle estimate.
      const androidBytes = peer.diskAllowanceBytes === diskAdmission.ANDROID_BUNDLE_ALLOWANCE_BYTES
        ? diskAdmission.ANDROID_BUNDLE_ALLOWANCE_BYTES : diskAdmission.ANDROID_ALLOWANCE_BYTES;
      needed += peer.label === 'mobile-pipeline-android' ? androidBytes : diskAdmission.DEFAULT_ALLOWANCE_BYTES;
      if (free < needed) return `disk: ${free} bytes free, sharing space with ${peer.label}`;
    }
  } catch { /* Leave unavailable inventory to the existing disk admission check. */ }
  return '';
}
function machineSaturation(policy) {
  if (process.platform !== 'darwin') return '';
  const state = machineState();
  return state.reason ? `${state.reason}: ${state.detail}` : competingDiskWork(policy);
}
async function waitForMachineHeadroom(policy) {
  if (!ownsLease || headroomWaitMs === 0) return;
  const startedAt = Date.now();
  const deadline = startedAt + headroomWaitMs;
  const waitedFor = () => `${Math.round((Date.now() - startedAt) / 1000)} s`;
  let waited = false;
  let settled = false;
  // Builds that waited out the same busy spell re-check after a random delay,
  // so they do not all start the moment the load average dips.
  for (let reason = machineSaturation(policy); ; reason = machineSaturation(policy)) {
    if (!reason && waited && !settled) {
      settled = true;
      await new Promise(resolve => setTimeout(resolve, Math.floor(Math.random() * 60000)));
      continue;
    }
    if (!reason) break;
    settled = false;
    if (stopping || dispatchDraining || dispatchStopRequested()) return;
    if (Date.now() >= deadline) {
      console.log(`[HeavyDeployLease] ${label} starting after waiting ${waitedFor()}, the ${Math.round(headroomWaitMs / 60000)} min cap, despite ${reason}.`);
      return;
    }
    if (!waited) {
      // A queued build still holds its lease and runs the reserve watcher.
      // Yield through normal capacity waiting if it cannot even fit alone.
      // start() checks again under the shared gate immediately before spawn.
      if (competingBuilds.has(label)) diskAdmission.inspect(policy);
      console.log(`[HeavyDeployLease] ${label} holding its lease until this machine has headroom (${reason}).`);
    }
    waited = true;
    await new Promise(resolve => setTimeout(resolve, Math.max(pollMs, 15000)));
  }
  if (waited) console.log(`[HeavyDeployLease] ${label} has headroom after waiting ${waitedFor()}; starting (${machineState().detail}).`);
}

async function acquire(diskPolicy) {
  fs.mkdirSync(path.dirname(leaseDir), { recursive: true });
  const inheritedOwner = readOwner();
  if (
    inheritedLease &&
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
    if (dispatchStopRequested()) { dispatchDraining = true; return; }
    try {
      fs.mkdirSync(leaseDir);
      const now = new Date().toISOString();
      writeOwner({
        pid: process.pid,
        label,
        ...(label === 'mobile-pipeline-android' ? { diskAllowanceBytes: diskPolicy.allowanceBytes } : {}),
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
          try {
            writeOwner({ ...owner, heartbeatAt: new Date().toISOString() }, heartbeatPath);
          } catch (error) {
            console.error(`[HeavyDeployLease] Heartbeat failed (${error.code || 'write error'}); stopping owned work before releasing its lease.`);
            terminate('SIGTERM', 1);
          }
        } else if (ownsLease) {
          console.error('[HeavyDeployLease] Lease ownership changed; stopping owned work.');
          terminate('SIGTERM', 1);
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

function childGroupAlive(pid) {
  if (!pid) return false;
  if (process.platform === 'win32') return !windowsTreeStopped || processExists(pid);
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
}

function signalOwnedChild(pid, signal) {
  if (!pid) return;
  if (process.platform === 'win32') {
    // Terminate the owned Windows command tree, including a command-shell wrapper.
    try {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'pipe', timeout: 15000 });
      windowsTreeStopped = true;
    } catch (error) {
      console.error('[HeavyDeployLease] Windows command-tree shutdown was not verified; retaining its lease for native owner inspection.');
    }
    return;
  }
  try { process.kill(-pid, signal); } catch (error) {
    if (error?.code !== 'ESRCH') console.error('[HeavyDeployLease] Could not stop owned process group; retaining its lease.');
  }
}

function terminate(signal, exitCode = 128 + (os.constants.signals[signal] || 15)) {
  if (stopping) return;
  stopping = true;
  clearInterval(heartbeat);
  clearInterval(releaseMonitor);
  const pid = child?.pid;
  signalOwnedChild(pid, signal);
  const finish = () => {
    if (childGroupAlive(pid)) return;
    clearInterval(shutdownMonitor);
    clearTimeout(killTimer);
    if (androidCompilerCustody && pid) {
      try { androidCompilerCustody.closed(pid); }
      catch { console.error('[HeavyDeployLease] Android compiler closure receipt unavailable.'); }
    }
    child = undefined;
    release();
    process.exit(exitCode);
  };
  // Keep the parent and lease alive until the owned process group actually exits.
  shutdownMonitor = setInterval(finish, 100);
  killTimer = setTimeout(() => signalOwnedChild(pid, 'SIGKILL'), 5000);
  finish();
}

process.on('SIGINT', () => dispatchStopFile ? requestDispatchDrain() : terminate('SIGINT'));
process.on('SIGTERM', () => dispatchStopFile ? requestDispatchDrain() : terminate('SIGTERM'));
process.on('exit', () => {
  if (!childGroupAlive(child?.pid)) release();
});

function verifyBoundReleaseSource() {
  if (!Object.prototype.hasOwnProperty.call(process.env, 'AGLIT_DEPLOY_SOURCE_REVISION')) return;
  const revision = process.env.AGLIT_DEPLOY_SOURCE_REVISION;
  if (!revision || revision.trim() !== revision) {
    throw new Error('Bound deployment source revision is missing or invalid.');
  }
  const sourceRoot = fs.realpathSync(path.resolve(__dirname, '../..'));
  const cwd = fs.realpathSync(process.cwd());
  const relativeCwd = path.relative(sourceRoot, cwd);
  if (relativeCwd === '..' || relativeCwd.startsWith(`..${path.sep}`) || path.isAbsolute(relativeCwd)) {
    throw new Error('Bound deployment must execute inside its source checkout.');
  }
  const committedSource = process.env.AGLIT_DEPLOY_COMMITTED_SOURCE === '1';
  const gitRoot = committedSource
    ? process.env.AGLIT_DEPLOY_SOURCE_GIT_ROOT
    : sourceRoot;
  if (!gitRoot) throw new Error('Bound deployment Git provenance is missing.');
  const git = args => execFileSync('git', args, {
    cwd: gitRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const actualGitRoot = fs.realpathSync(git(['rev-parse', '--show-toplevel']));
  if (actualGitRoot !== fs.realpathSync(gitRoot)) {
    throw new Error('Bound deployment Git root does not match its source checkout.');
  }
  const expected = git(['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]);
  if (committedSource) {
    const manifestPath = process.env.AGLIT_DEPLOY_SOURCE_MANIFEST;
    if (!manifestPath) throw new Error('Bound deployment source manifest is missing.');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (typeof manifest.sourceRoot !== 'string' ||
        fs.realpathSync(manifest.sourceRoot) !== sourceRoot ||
        manifest.sourceCommit !== expected ||
        process.env.AGLIT_DEPLOY_SOURCE_COMMIT !== expected ||
        manifest.sourceTree !== git(['rev-parse', `${expected}^{tree}`])) {
      throw new Error('Bound deployment archive provenance does not match the expected revision.');
    }
  } else if (git(['rev-parse', 'HEAD']) !== expected) {
    throw new Error('Bound deployment source revision does not match the executing checkout HEAD.');
  }
  console.log(`[HeavyDeployLease] Verified bound source ${expected}.`);
}

async function main() {
  if (process.platform === 'darwin' && process.env.AGLIT_PACKAGE_OUTPUT_OPERATION !== undefined) {
    require('./package-output-lifecycle.cjs').awaitRootAdmission();
  }
  const diskPolicy = diskAdmission.policy(argv.slice(0, separator));
  verifyBoundReleaseSource();
  await acquire(diskPolicy);
  if (stopping || dispatchDraining || dispatchStopRequested()) { release(); return; }
  if (finiteWorktreeMaintenance) {
    maintenanceDeadlineMs = Date.now() + maintenanceRuntimeMs;
    maintenanceTimer = setTimeout(() => {
      console.error('[HeavyDeployLease] Worktree maintenance exceeded its bounded window; deferring.');
      terminate('SIGTERM', 124);
    }, maintenanceRuntimeMs);
    maintenanceTimer.unref();
  }
  // Apply before spawn so build subprocesses inherit the lower scheduling priority.
  // Keep any already-lower priority; never compete with interactive device control.
  try {
    // Windows Idle and BelowNormal can starve dependency and compiler startup.
    // Windows retains caller scheduling; the existing worker/thread caps still bound builds.
    const floor = process.platform === 'win32' ? os.constants.priority.PRIORITY_NORMAL
      : finiteWorktreeMaintenance ? 15 : os.constants.priority.PRIORITY_LOW;
    os.setPriority(Math.max(os.getPriority(), floor));
  } catch (error) {
    console.warn(`[HeavyDeployLease] Could not lower build priority: ${error.code || error.message}`);
  }
  if (maintenanceScript && process.env.AGLIT_DEPLOY_COMMITTED_SOURCE !== '1' &&
      process.env.AGLIT_DEPLOY_STARTUP_CLEANUP_DONE !== '1' &&
      !commandArgs.some(arg => ['--help', '-h', '--dry-run', '-n', '--scan-only', '--skip-startup-cleanup'].includes(arg))) {
    const scriptPath = path.resolve(maintenanceScript);
    // Never pass an unknown option to an old deployer: historical versions
    // ignore unknown flags and could start a real release instead of cleanup.
    if (!fs.readFileSync(scriptPath, 'utf8').includes("args.includes('--cleanup-only')")) {
      throw new Error('Deploy maintenance entrypoint is unavailable in this tooling revision.');
    }
    console.log('[HeavyDeployLease] Running separately locked deploy cleanup before starting the build.');
    await new Promise((resolve, reject) => {
      child = spawn(process.execPath, [__filename, '--label', 'deploy-startup-cleanup', '--wait-ms', String(waitMs), '--',
        process.execPath, scriptPath, '--cleanup-only'], {
        cwd: process.cwd(), env: { ...process.env, AGLIT_HEAVY_DEPLOY_LOCK_ROOT: sharedLeaseRoot,
          AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID: '', AGLIT_DEPLOY_STARTUP_CLEANUP_DONE: '1' }, stdio: 'inherit', windowsHide: true,
        detached: process.platform !== 'win32',
      });
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        if (process.platform === 'win32') child = undefined;
        if (code === 0) { child = undefined; resolve(); }
        else reject(new Error(`Deploy cleanup exited ${signal || code}; no build started.`));
      });
    });
    process.env.AGLIT_DEPLOY_STARTUP_CLEANUP_DONE = '1';
  }
  if (stopping) return;
  await waitForMachineHeadroom(diskPolicy);
  // Cap Go (esbuild), Rayon (SWC), and Node's background thread pool only
  // for the build process tree. The serving runtime keeps its own CPU budget.
  if (stopping || dispatchDraining || dispatchStopRequested()) { release(); return; }
  const buildMaxProcs = String(
    Math.max(
      1,
      Number.parseInt(
        process.env.AGLIT_BUILD_MAX_PROCS || '1',
        10
      ) || 1
    )
  );
  console.log(
    `[HeavyDeployLease] Starting without a machine admission queue; build worker cap ${buildMaxProcs}.`
  );
  child = diskAdmission.start(diskPolicy, sharedLeaseRoot, () => {
    if (label === 'android-package-build' && process.env.AGLIT_ANDROID_PIPELINE_BUILD_CUSTODY) {
      androidCompilerCustody = require('./android-pipeline-intermediates.cjs')
        .admitCompiler(label, command, commandArgs, path.resolve(__dirname, '../..'));
    }
    const owned = process.platform === 'darwin' && process.env.AGLIT_PACKAGE_OUTPUT_OPERATION !== undefined
      ? require('./package-output-lifecycle.cjs').groupCommand(command, commandArgs, 'heavy')
      : { command, args: commandArgs };
    return spawn(owned.command, owned.args, {
    cwd: process.cwd(),
    env: {
      ...process.env,
      GOMAXPROCS: process.env.GOMAXPROCS || buildMaxProcs,
      RAYON_NUM_THREADS: process.env.RAYON_NUM_THREADS || buildMaxProcs,
      UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || buildMaxProcs,
      ...(finiteWorktreeMaintenance
        ? { AGLIT_WORKTREE_MAINTENANCE_DEADLINE_MS: String(maintenanceDeadlineMs) }
        : {}),
      AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID:
        inheritedLease ? String(inheritedOwnerPid) : String(process.pid),
      AGLIT_HEAVY_DEPLOY_LOCK_ROOT: leaseRoot,
      AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT: '1',
      ...(ownsLease && releaseSignalPath
        ? { AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH: releaseSignalPath }
        : {}),
    },
    stdio: 'inherit',
    detached: process.platform !== 'win32',
    shell: process.platform === 'win32' && !/\.exe$/i.test(command),
    });
  });
  if (androidCompilerCustody && child.pid) {
    try { androidCompilerCustody.spawned(child.pid); }
    catch { console.error('[HeavyDeployLease] Android compiler launch receipt unavailable.'); }
  }
  child.once('error', error => {
    console.error(`[HeavyDeployLease] Failed to start ${label}: ${error.message}`);
    if (stopping) return;
    child = undefined;
    release();
    process.exitCode = 1;
  });
  child.once('exit', (code, signal) => {
    if (stopping) return;
    if (dispatchStopFile) {
      // A coordinator can exit while its package workers remain in this group.
      // Keep the real global owner and heartbeat until those admitted workers
      // close naturally. An exit status is neither native closure nor a reason
      // to signal unrelated package workflows.
      const pid = child?.pid;
      const exitCode = signal ? 128 + (os.constants.signals[signal] || 15) : Number.isInteger(code) ? code : 1;
      requestDispatchDrain();
      const finish = () => {
        if (childGroupAlive(pid)) return;
        clearInterval(dispatchExitMonitor);
        child = undefined;
        release();
        process.exitCode = exitCode;
      };
      dispatchExitMonitor = setInterval(finish, 100);
      finish();
      return;
    }
    if (process.platform !== 'win32' && (signal || code !== 0)) {
      terminate(signal || 'SIGTERM', signal ? 128 + (os.constants.signals[signal] || 15) : Number.isInteger(code) ? code : 1);
      return;
    }
    child = undefined;
    release();
    process.exitCode = signal ? 128 + (os.constants.signals[signal] || 15) : Number.isInteger(code) ? code : 1;
  });
}

main().catch(error => {
  console.error(`[HeavyDeployLease] ${error.message}`);
  if (child?.pid) { terminate('SIGTERM', error.exitCode || 1); return; }
  if (stopping) return;
  release();
  if (error.capacityReason) console.error(JSON.stringify(diskAdmission.frame(error)));
  process.exitCode = error.exitCode || 1;
});
