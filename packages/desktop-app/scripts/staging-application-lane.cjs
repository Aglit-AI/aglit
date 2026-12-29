#!/usr/bin/env node
'use strict';

// The platform publisher builds one signed application archive per eligible
// Staging source and installed native fingerprint. An enrolled recipient uses
// its local archive or pulls it from the publisher, then starts its installed
// CLI in a detached process. Deferred restarts wait for the runtime to be idle.
// A superseding native install or newer lane build ends an older pending update.
if (process.env.AGLIT_DESKTOP_ENVIRONMENT && process.env.AGLIT_DESKTOP_ENVIRONMENT !== 'staging')
  throw Error('The application fast lane is Staging only');
process.env.AGLIT_DESKTOP_ENVIRONMENT = 'staging';
// Selects the retained-bytes classifier in eligibility and packaging (runtime-source-compatibility.cjs).
process.env.AGLIT_STAGING_APPLICATION_LANE = '1';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const MAC_BUILDER = '39469cef-b153-4de8-8975-ef881ec5c4ee';
const WINDOWS_BUILDER = 'd942cdcb-a4d8-4ecd-bfa7-c55106a6bc18';
const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=15'];
const windows = process.platform === 'win32' && process.arch === 'x64';
const windowsApplication = windows && require('./utils/windows-staging-application.cjs');
const ARTIFACTS = '.aglit-ai/pipelines/artifacts/' + (windows ? 'windows-application' : 'mac-application');
const INBOUND = path.join(os.homedir(), ARTIFACTS + '-inbound');
const STAGING_ROOT = windows ? path.join(process.env.APPDATA, 'Aglit Computer Use (Staging)') :
  path.join(os.homedir(), 'Library/Application Support/Aglit Computer Use (Staging)');
const MAX_ARCHIVE = 128 * 1024 ** 2;
const TRANSFER_BUDGET_MS = 20 * 60 * 1000;
// Retry every 30 s for the first 20 min, then every 2 min. The backstop only
// ends a process orphaned by a host that never goes idle.
const FAST_RETRY_MS = 20 * 60 * 1000;
const APPLY_BACKSTOP_MS = 24 * 60 * 60 * 1000;
function log(fields) {
  const report = {kind: 'aglit-staging-application-lane-v1', at: new Date().toISOString(), ...fields};
  console.log(JSON.stringify(report));

  const resultFile = process.env.AGLIT_PIPELINE_RESULT_FILE;
  if (fields.phase !== 'skipped' || resultFile === undefined) return;
  const receipts = require('../../../scripts/deploy/package-receipt-files.cjs');
  receipts.directory(path.dirname(resultFile), true);
  const {kind, phase, source, reason} = report;
  receipts.exclusive(resultFile, JSON.stringify({version: 1, message: JSON.stringify({kind, phase, source, reason})}));
}
const DELIBERATE_SKIPS = new Set(['native-or-unclassified-input-changed', 'baseline-source-unavailable-or-unrelated']);
// Build-time skips (runtime_baseline_mismatch) exit 0 with their own reason, e.g.
// retained-sdk-changed when the sealed SDK would go stale. Build errors still fail.
const BUILD_SKIPS = new Set(['retained-sdk-changed', 'supervisor-closure-changed', 'build-not-reproducible', 'file-set-changed', 'scope-changed', 'unsafe-installed-file', 'compiled-native-comparison-changed']);
// Agle applies only after the update path was validated on this host (an operator creates this file).
const ENABLED = path.join(INBOUND, 'enabled');
// The newest scheduled apply. An older pending apply stops when this names another source.
const LATEST = path.join(INBOUND, 'latest-apply.json');
// The app records each restart decision for a signed application activation.
const DEFERRAL = path.join(STAGING_ROOT, 'Aglit AI (Staging)', 'deploy', 'computer-use-application-deferral.json');
const hex40 = value => /^[a-f0-9]{40}$/.test(value || '');

function pipelineSource() {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim();
  const source = process.env.AGLIT_PIPELINE_SOURCE_COMMIT;
  if (!hex40(source) || source !== head) throw Error('The application fast lane runs only as a Pipeline step at its exact source');
  return source;
}

async function build() {
  if (!windows && process.platform !== 'darwin') throw Error('Native Staging application signer required');
  const source = pipelineSource();
  const {installedMacEligibility} = require('./utils/mac-application-eligibility.cjs');
  const eligibility = windows ? await windowsApplication.eligibility(root, source) : installedMacEligibility(root, source, 'staging');
  const {baselineRoot, baselineFingerprint, signing, ...decision} = eligibility;
  if (eligibility.decision !== 'application-candidate') {
    // Native inputs changed (or the baseline is newer than this source): a deliberate skip.
    // Anything else means the baseline or signer could not be verified, which is a lane failure.
    const awaitingWindowsEnrollment = windows && ['windows-native-enrollment-required', 'windows-publisher-not-configured'].includes(eligibility.reason);
    if (!awaitingWindowsEnrollment && !DELIBERATE_SKIPS.has(eligibility.reason)) throw Error('Staging baseline or signer unverified: ' + eligibility.reason);
    return log({phase: 'skipped', source, ...decision});
  }
  const started = Date.now();
  require('../../../scripts/deploy/package-build-dependencies.cjs').ensurePackageDependencies(path.join(root, 'packages/desktop-app'));
  const {buildApplication, lastApplicationSkip} = require('./utils/build-mac-application.cjs');
  const result = await buildApplication({source, environment: 'staging', eligibility});
  if (!result) {
    const skipped = lastApplicationSkip() || {reason: 'compiled-native-comparison-changed'};
    if (!BUILD_SKIPS.has(skipped.reason)) throw Error('Unrecognized application build skip: ' + JSON.stringify(skipped));
    return log({phase: 'skipped', source, ...decision, reason: skipped.reason, detail: skipped.detail});
  }
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(result.artifact)).digest('hex');
  log({phase: 'built', source, baselineSource: eligibility.baselineSource, baselineFingerprint, sha256,
    bytes: fs.statSync(result.artifact).size, reused: result.reused, buildMs: Date.now() - started});
}

// Agle's installed Staging baseline, read the same way eligibility reads it.
function installedBaseline() {
  if (windows) {
    const {source, version, fingerprint, enrolled} = windowsApplication.installedBaseline();
    return {source, version, fingerprint, enrolled};
  }
  const installed = JSON.parse(fs.readFileSync(path.join(STAGING_ROOT, 'installation.json'), 'utf8'));
  if (installed.kind !== 'aglit-computer-use-installation-v1' || installed.environment !== 'staging' ||
      typeof installed.executable !== 'string' || !installed.executable.startsWith(STAGING_ROOT + path.sep))
    throw Error('Installed Staging baseline identity is unverified');
  const info = path.join(path.resolve(installed.executable, '../..'), 'Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json');
  const baseline = JSON.parse(fs.readFileSync(info, 'utf8'));
  if (baseline.gitCommit !== installed.sourceCommit || !/^[a-f0-9]{64}$/.test(baseline.fingerprint || ''))
    throw Error('Installed Staging baseline metadata is unverified');
  return {source: installed.sourceCommit, version: installed.version, fingerprint: baseline.fingerprint};
}

// The apply step runs in a pipeline checkout without installed packages, so the
// staging-app build stages are read from the YAML text instead of require('yaml').
function stagingAppBuildStages(text, branch) {
  const lines = text.split('\n'), stages = [];
  for (let index = 0; index < lines.length; index++) {
    const lane = /^(\s*)([a-z-]+):\s*$/.exec(lines[index]);
    if (!lane || lane[2] !== branch) continue;
    let stage = null;
    for (let next = index + 1; next < lines.length; next++) {
      const line = lines[next];
      if (!line.trim() || /^\s*#/.test(line)) continue;
      if (line.search(/\S/) <= lane[1].length) break;
      const item = /^\s*-\s+([A-Za-z]+):\s*(.*?)\s*$/.exec(line), field = /^\s+([A-Za-z]+):\s*(.*?)\s*$/.exec(line);
      if (item) stages.push(stage = {[item[1]]: item[2]});
      else if (field && stage) stage[field[1]] = field[2];
    }
  }
  return stages;
}

function configuredBuilder() {
  const text = fs.readFileSync(path.join(root, 'packages/cli/.aglit/pipelines.yaml'), 'utf8');
  const builds = stagingAppBuildStages(text, windows ? 'windows-staging-app' : 'staging-app').filter(stage => stage.id === 'build');
  if (builds.length !== 1 || builds[0].employeeId !== (windows ? WINDOWS_BUILDER : MAC_BUILDER))
    throw Error('The Staging application pipeline does not select a trusted archive builder');
  return windows ? 'eglit' : 'brian';

}

async function apply() {
  if (!windows && process.platform !== 'darwin') throw Error('Enrolled native Staging host required');
  const source = pipelineSource();
  if (windows && fs.existsSync(INBOUND)) require('../../../scripts/deploy/package-receipt-files.cjs').directory(INBOUND, true);
  reportPreviousApply(source);
  const baseline = installedBaseline();
  if (windows && !baseline.enrolled) return log({phase: 'skipped', source, reason: 'windows-native-enrollment-required'});
  if (!fs.existsSync(ENABLED)) return log({phase: 'skipped', source, reason: 'lane-not-enabled-on-this-host', enable: ENABLED});
  if (baseline.source === source) return log({phase: 'skipped', source, reason: 'already-running'});
  const builder = configuredBuilder();
  const remote = ARTIFACTS + '/staging-' + source + '-' + baseline.fingerprint + '/application.runtime.gz';
  // Eglit consumes the archive directly. Other Windows devices pull the same bytes.
  const localArchive = windows && process.argv[2] === 'apply-local' ? path.join(os.homedir(), remote) : null;
  if (localArchive && fs.existsSync(localArchive)) {
    require('../../../scripts/deploy/package-receipt-files.cjs').directory(path.dirname(localArchive), true);
    return scheduleApply(localArchive, source);
  }
  if (windows && process.argv[2] === 'apply-local') return log({phase: 'skipped', source, reason: 'no-archive-for-installed-baseline', baseline, builder});
  const host = require('../../../scripts/lib/tailnet.cjs').tailnetHost(builder);
  const destination = (windows ? 'shiki@' : 'aglit@') + host;
  const ssh = windows ? path.join(process.env.SystemRoot, 'System32/OpenSSH/ssh.exe') : '/usr/bin/ssh';
  const commands = windows ? windowsApplication.remoteTransfer(remote) : {
    probe: 'if ! test -f ' + remote + '; then exit 44; fi; /usr/bin/shasum -a 256 ' + remote + ' && /usr/bin/stat -f %z ' + remote,
    copy: offset => '/usr/bin/tail -c +' + (offset + 1) + ' ' + remote,
  };
  // The builder prints the archive hash only when it built this exact source against this baseline.
  const probe = spawnSync(ssh, [...SSH_OPTIONS, destination, commands.probe],
    {encoding: 'utf8', timeout: 60000});
  if (probe.status === 44) return log({phase: 'skipped', source, reason: 'no-archive-for-installed-baseline', baseline, builder});
  const [hashLine, sizeLine] = (probe.stdout || '').trim().split('\n');
  const sha256 = (hashLine || '').split(/\s+/)[0], size = Number(sizeLine);
  if (probe.status !== 0 || !/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(size) || size < 1 || size > MAX_ARCHIVE)
    throw Error('Could not read the signed application archive from the builder: ' + (probe.stderr || '').trim().slice(0, 300));

  await require('../../../scripts/deploy/package-receipt-files.cjs').privateDirectory(INBOUND, true);
  const target = path.join(fs.realpathSync(INBOUND), source + '-' + baseline.fingerprint + '.runtime.gz');
  const partial = target + '.' + crypto.randomUUID() + '.partial';
  const started = Date.now();
  try {
    // Devices on client-isolated Wi-Fi reach the builder only through a Tailscale
    // relay, where one 65 MB copy can outlast any single timeout. Resume from the
    // bytes already received until the whole archive arrives; the hash below
    // still proves it.
    const deadline = Date.now() + TRANSFER_BUDGET_MS;
    let failure = '';
    fs.writeFileSync(partial, '', {mode: 0o600, flag: 'wx'});
    for (let attempt = 1; fs.statSync(partial).size < size; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw Error('Archive transfer failed after ' + (attempt - 1) + ' attempts (' + fs.statSync(partial).size + ' of ' + size + ' bytes): ' + failure);
      const offset = fs.statSync(partial).size, out = fs.openSync(partial, 'a');
      try {
        const copied = spawnSync(ssh, [...SSH_OPTIONS, '-o', 'ServerAliveInterval=15', destination, commands.copy(offset)], {stdio: ['ignore', out, 'pipe'], encoding: 'utf8', timeout: Math.min(remaining, 5 * 60000)});
        if (copied.status !== 0) failure = copied.error?.code === 'ETIMEDOUT' ? 'attempt timed out' : (copied.stderr || '').trim().slice(0, 300) || 'exit ' + copied.status;
      } finally { fs.closeSync(out); }
      const received = fs.statSync(partial).size;
      if (received > size) throw Error('Transferred archive is larger than the builder reported');
      // Retry only a transfer that moved; an attempt that fails with nothing received is not a slow link.
      if (received === offset && received < size) throw Error('Archive transfer failed: ' + failure);
    }
    if (!windows) fs.chmodSync(partial, 0o600);
    if (crypto.createHash('sha256').update(fs.readFileSync(partial)).digest('hex') !== sha256) throw Error('Transferred archive hash differs');
    fs.rmSync(target, {force: true});
    fs.renameSync(partial, target);
  } finally {
    fs.rmSync(partial, {force: true});
  }
  log({phase: 'delivered', source, baseline, builder, sha256, bytes: size, transferMs: Date.now() - started});

  return scheduleApply(target, source);
}

async function scheduleApply(target, source) {
  await require('../../../scripts/deploy/package-receipt-files.cjs').privateDirectory(INBOUND, true);
  // The update restarts the Staging app that runs this step, so apply after the
  // step has reported, from a process outside the step's process group.
  const latest = LATEST + '.' + process.pid + '.tmp';
  fs.writeFileSync(latest, JSON.stringify({source, at: new Date().toISOString()}), {mode: 0o600});
  fs.renameSync(latest, LATEST);
  const output = fs.openSync(path.join(INBOUND, source + '.apply.log'), 'a', 0o600);
  const detachedEnvironment = {...process.env};
  delete detachedEnvironment.AGLIT_PIPELINE_RESULT_FILE;
  const child = spawn(process.execPath, [__filename, 'apply-detached', target, source], {
    cwd: INBOUND, detached: true, windowsHide: true, stdio: ['ignore', output, output], env: detachedEnvironment,
  });
  fs.closeSync(output);
  child.unref();
  log({phase: 'apply-scheduled', source, pid: child.pid, log: path.join(INBOUND, source + '.apply.log')});
}

// The detached apply outlives its step, so the next lane run reports how it ended.
function reportPreviousApply(source) {
  try {
    const logs = fs.readdirSync(INBOUND).filter(name => name.endsWith('.apply.log') && name !== source + '.apply.log')
      .map(name => ({name, mtime: fs.statSync(path.join(INBOUND, name)).mtimeMs})).sort((a, b) => b.mtime - a.mtime);
    if (!logs.length) return;
    const lines = fs.readFileSync(path.join(INBOUND, logs[0].name), 'utf8').trim().split('\n');
    let last = null;
    try { last = JSON.parse(lines.at(-1)); } catch { last = {unparsed: lines.at(-1)?.slice(0, 300)}; }
    log({phase: 'previous-apply', log: logs[0].name, at: new Date(logs[0].mtime).toISOString(), result: last});
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function latestScheduled() {
  try { return JSON.parse(fs.readFileSync(LATEST, 'utf8')).source || null; } catch { return null; }
}

// Why the app deferred: its own record of this attempt's restart decision.
function deferralRecord(since) {
  try {
    const record = JSON.parse(fs.readFileSync(DEFERRAL, 'utf8'));
    if (!(Date.parse(record.at) >= since - 1000)) return {recorded: false};
    const counted = /; counted: (.*)$/.exec(record.detail || '')?.[1]?.split('; ');
    return {recorded: true, outcome: record.outcome, appReason: record.reason, appSince: record.since,
      detail: record.detail, ...(counted ? {counted} : {})};
  } catch (error) {
    return {recorded: false, ...(error.code === 'ENOENT' ? {} : {recordError: String(error.message).slice(0, 200)})};
  }
}

async function applyDetached(archive, source) {
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const cli = windows ? process.execPath : path.join(os.homedir(), '.local/bin/aglit-staging');
  const prefix = windows ? [windowsApplication.cli()] : [];
  const started = Date.now();
  const coordinate = /(?:^|[/\\])(?:staging-)?([a-f0-9]{40})-([a-f0-9]{64})(?:\.runtime\.gz|[/\\]application\.runtime\.gz)$/.exec(archive);
  if (!coordinate || coordinate[1] !== source) throw Error('Signed archive source coordinate differs');
  const expectedFingerprint = coordinate[2];
  let lastReason = null;
  await delay(15000);
  for (let attempt = 1; Date.now() - started < APPLY_BACKSTOP_MS; attempt++) {
    let installed;
    // A native install rewrites the baseline; read it again next cycle.
    try { installed = installedBaseline(); }
    catch (error) {
      log({phase: 'apply-waiting', source, attempt, reason: 'baseline-unreadable', error: String(error.message).slice(0, 200)});
      await delay(30000);
      continue;
    }
    if (installed.source === source) return log({phase: 'skipped', source, reason: 'already-running'});
    // A native install moved the baseline this archive was signed against.
    if (installed.fingerprint !== expectedFingerprint)
      return log({phase: 'superseded', source, reason: 'native-install', installed, attempt});
    const latest = latestScheduled();
    if (latest && latest !== source) return log({phase: 'superseded', source, reason: 'newer-lane-build', newer: latest, attempt});
    // This lane can be delivered before the receiver has the new CLI or
    // Desktop. Check the installed VM owner before invoking a legacy updater.
    let hold;
    try {
      const {control} = require('../../cli/src/control.cjs');
      const status = await control(path.join(STAGING_ROOT, 'Aglit AI (Staging)', 'ipc', 'sdk-ipc.json'), 'status');
      const receipt = JSON.parse(fs.readFileSync(path.join(STAGING_ROOT, 'installation.json'), 'utf8'));
      hold = require('../../cli/src/updates.cjs').guestRestartHold(receipt, status.pid);
    } catch { hold = 'VM activity to be confirmed'; }
    if (hold) {
      log({phase: 'apply-deferred', source, attempt, reason: hold});
      await delay(120000);
      continue;
    }
    const attemptStarted = Date.now();
    const run = spawnSync(cli, [...prefix, 'update', '--application', archive, '--json'], {encoding: 'utf8', timeout: 5 * 60000});
    let result = null;
    try { result = JSON.parse(run.stdout); } catch { /* reported below */ }
    if (run.status === 0 && result?.source === source && (result.updated === true || result.updated === false && !result.deferred && !result.updating))
      return log({phase: 'running', source, attempt, pendingMs: Date.now() - started, result});
    if (run.status === 0 && (result?.deferred || result?.updating)) {
      const why = deferralRecord(attemptStarted);
      const key = JSON.stringify([result.reason, why.appReason, why.counted]);
      // Every attempt is logged; the full detail only when the reason changes.
      log({phase: 'apply-deferred', source, attempt, reason: result.reason || 'updating', ...why,
        ...(key === lastReason ? {detail: undefined, counted: undefined, sameAsPrevious: true} : {})});
      lastReason = key;
      await delay(Date.now() - started < FAST_RETRY_MS ? 30000 : 120000);
      continue;
    }
    // Not retried: an activation error may need recovery and the native lane is still coming.
    return log({phase: 'apply-failed', source, attempt, status: run.status, ...deferralRecord(attemptStarted),
      stdout: (run.stdout || '').slice(-600), stderr: (run.stderr || '').slice(-600)});
  }
  log({phase: 'apply-expired', source, backstopMs: APPLY_BACKSTOP_MS});
}

const [command, ...rest] = process.argv.slice(2);
const actions = {build, apply, ...(windows ? {'apply-local': apply} : {}), 'apply-detached': () => applyDetached(...rest)};
if (!actions[command] || (command === 'apply-detached' ? rest.length !== 2 || !hex40(rest[1]) || !path.isAbsolute(rest[0]) : rest.length))
  throw Error('Use build or apply');
// Deliberate skips exit 0; errors fail this separate pipeline visibly. It blocks
// nothing: the Desktop and CLI pipeline remains the release of record.
actions[command]().catch(error => {
  // A disk-capacity refusal is a wait, not a failure: the heavy lease (or a child
  // that already printed it) leaves its terminal waiting frame, and Pipelines waits
  // and resumes only when that frame is the last output and the exit code is 75.
  // Print nothing after it, exactly as package-commands.cjs does.
  if (error?.exitCode === 75 || error?.status === 75) {
    if (error.capacityReason) console.error(JSON.stringify(require('../../../scripts/deploy/heavy-deploy-lease-disk-admission.cjs').frame(error)));
    process.exitCode = 75;
    return;
  }
  log({phase: 'failed', command, error: String(error?.message || error).slice(0, 600)});
  process.exitCode = 1;
});
