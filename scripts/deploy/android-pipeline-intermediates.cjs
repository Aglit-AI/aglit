'use strict';

// The registered Android command keeps its source lane until the supervisor
// publishes a terminal receipt. Only that supervisor can reclaim intermediates.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const files = require('./package-receipt-files.cjs');

const reference = 'AGLIT_ANDROID_PIPELINE_BUILD_CUSTODY';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const commit = /^[a-f0-9]{40}$/;
const relative = 'android/app/build/intermediates';
const write = (file, data) => files.exclusive(file, JSON.stringify(data) + '\n');
const parse = record => JSON.parse(record.bytes);
const validPid = pid => Number.isSafeInteger(pid) && pid > 1;

function absent(pid, group = false) {
  if (!validPid(pid)) return false;
  try { process.kill(group ? -pid : pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

function begin(plan, environment) {
  delete environment[reference];
  if (process.platform !== 'darwin' || plan.script !== 'build:apps:android' || plan.shellCommand ||
      path.join(plan.buildDirectory, 'packages/mobile-app') !== plan.cwd) return null;
  // An updated controller can still admit an earlier source without this protocol.
  if (!fs.existsSync(path.join(plan.buildDirectory, 'scripts/deploy/android-pipeline-intermediates.cjs'))) return null;
  const directory = path.dirname(plan.receiptPath);
  const externalCommand = path.dirname(directory);
  if (path.dirname(externalCommand) !== path.join(plan.stateDirectory, 'external/commands') ||
      !uuid.test(path.basename(externalCommand))) return null;
  const intentFile = path.join(directory, 'android-compiler-intent.json');
  const admissionFile = path.join(directory, 'android-compiler-admission.json');
  const launchFile = path.join(directory, 'android-compiler-launch.json');
  const terminalFile = path.join(directory, 'android-compiler-terminal.json');
  const identity = { token: plan.token, runId: plan.runId, source: plan.sourceCommit, cwd: plan.cwd };
  files.need(uuid.test(identity.token) && uuid.test(identity.runId) && commit.test(identity.source) &&
    uuid.test(path.basename(directory)) && plan.receiptPath === path.join(directory, 'receipt.json') &&
    environment.AGLIT_PACKAGE_CD_SOURCE_COMMIT === identity.source, 'Original registered Android build required');
  files.directory(directory, true);
  write(intentFile, identity);
  const originalIntent = files.read(intentFile);
  environment[reference] = intentFile;

  return {
    reclaimAfterReserve() {
      files.unchanged(intentFile, originalIntent);
      const admission = files.read(admissionFile);
      if (!admission) return 'not-started';
      const launch = files.read(launchFile);
      const terminal = files.read(terminalFile);
      if (!launch || !terminal) return 'unconfirmed';
      const owner = parse(admission);
      const { admissionSha256, compilerPgid } = parse(launch);
      if (owner.intentSha256 !== originalIntent.sha256 || admissionSha256 !== admission.sha256 ||
          parse(terminal).launchSha256 !== launch.sha256 ||
          !absent(owner.wrapperPid) || !absent(owner.wrapperPid, true) || !absent(compilerPgid, true)) return 'unconfirmed';
      if (!owner.intermediatesAbsentAtAdmission) return 'preserved';
      const target = path.join(plan.cwd, relative);
      files.canonical(target);
      if (!fs.existsSync(target)) return 'absent';
      files.directory(target);
      const named = fs.lstatSync(target);
      const tracked = spawnSync('/usr/bin/git', ['--no-optional-locks', 'ls-files', '--', relative], {
        cwd: plan.cwd, encoding: 'utf8', timeout: 5000, maxBuffer: 65536,
      });
      if (tracked.error || tracked.status !== 0 || tracked.stdout || tracked.stderr) return 'preserved';
      const open = spawnSync('/usr/sbin/lsof', ['-nP', '+D', target], {
        encoding: 'utf8', timeout: 15000, maxBuffer: 65536,
      });
      if (open.error || open.status !== 1 || open.stdout || open.stderr) return 'unconfirmed';
      files.unchanged(admissionFile, admission);
      files.unchanged(launchFile, launch);
      files.unchanged(terminalFile, terminal);
      files.directory(target);
      const current = fs.lstatSync(target);
      if (named.dev !== current.dev || named.ino !== current.ino ||
          !absent(owner.wrapperPid) || !absent(owner.wrapperPid, true) || !absent(compilerPgid, true)) return 'preserved';
      fs.rmSync(target, { recursive: true });
      return 'reclaimed';
    },
  };
}

function admitCompiler(label, command, args, sourceRoot) {
  const intentFile = process.env[reference];
  if (!intentFile || process.platform !== 'darwin' || label !== 'android-package-build' ||
      command !== process.execPath || args[0] !== path.join(sourceRoot, 'packages/mobile-app/scripts/deploy-android.js') ||
      !args.includes('--fresh-version-code') || !args.includes('--build-only')) return null;
  const directory = path.dirname(intentFile);
  files.need(path.basename(intentFile) === 'android-compiler-intent.json' && uuid.test(path.basename(directory)), 'Original Android custody selector required');
  files.directory(directory, true);
  const intent = files.read(intentFile);
  files.need(intent, 'Original Android custody intent unavailable');
  const identity = parse(intent);
  files.need(uuid.test(identity.token) && identity.runId === process.env.AGLIT_PIPELINE_RUN_ID &&
    commit.test(identity.source) && identity.source === process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT &&
    identity.source === process.env.AGLIT_MOBILE_PACKAGE_SOURCE_COMMIT &&
    identity.cwd === process.cwd() && identity.cwd === path.join(sourceRoot, 'packages/mobile-app'), 'Original Android compiler binding changed');
  const group = spawnSync('/bin/ps', ['-p', String(process.pid), '-o', 'pgid='], {
    encoding: 'utf8', timeout: 5000, maxBuffer: 4096,
  });
  files.need(group.status === 0 && !group.stderr && group.stdout.trim() === String(process.pid),
    'Original detached Android compiler wrapper required');
  const target = path.join(identity.cwd, relative);
  files.canonical(target);
  const admissionFile = path.join(directory, 'android-compiler-admission.json');
  write(admissionFile, { intentSha256: intent.sha256, wrapperPid: process.pid, intermediatesAbsentAtAdmission: !fs.existsSync(target) });
  const admission = files.read(admissionFile);
  const launchFile = path.join(directory, 'android-compiler-launch.json');
  let launch;
  return {
    spawned(compilerPgid) {
      files.need(validPid(compilerPgid) && compilerPgid !== process.pid, 'Original Android compiler group required');
      files.unchanged(admissionFile, admission);
      write(launchFile, { admissionSha256: admission.sha256, compilerPgid });
      launch = files.read(launchFile);
    },
    closed(compilerPgid) {
      files.need(launch && parse(launch).compilerPgid === compilerPgid && absent(compilerPgid, true),
        'Original Android compiler group closure unconfirmed');
      files.unchanged(intentFile, intent);
      files.unchanged(admissionFile, admission);
      files.unchanged(launchFile, launch);
      write(path.join(directory, 'android-compiler-terminal.json'), { launchSha256: launch.sha256 });
    },
  };
}
module.exports = { begin, admitCompiler };
