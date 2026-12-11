'use strict';
// Loaded from the sealed native shell. Select only an authenticated application
// in this installation's private profile; caller environment is never authority.
const fs = require('node:fs');
const path = require('node:path');
const release = require('../api/src/services/deploy/runtime-release.cjs');
const schema = require('../shared/computer-use-application.schema.json');

function validateSelection(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== schema.required.slice().sort().join(',') ||
      Object.entries(schema.properties).some(([key, rule]) =>
        typeof value[key] !== 'string' || (rule.const ? value[key] !== rule.const : !new RegExp(rule.pattern).test(value[key]))))
    throw Error('Invalid signed application selection');
  return value;
}
function releaseDirectory(profile) {
  return path.join(profile, 'deploy', process.platform === 'win32' ? 'computer-use-runtime-releases' : 'runtime-releases');
}
function selectionFile(profile) { return path.join(profile, 'deploy', 'computer-use-application.json'); }
function activationFile(profile) { return path.join(profile, 'deploy', 'computer-use-application-activation.json'); }
function writePrivate(file, value) {
  const temporary = file + '.' + require('node:crypto').randomUUID() + '.incoming';
  fs.writeFileSync(temporary, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
  try { fs.renameSync(temporary, file); } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
function privateRecord(file, profile, limit) {
  if (process.platform === 'win32')
    require('../api/src/services/deploy/runtime-release-windows-custody.cjs').verify(path.dirname(file), profile, { file, privateFiles: true });
  else {
    release.privateDirectory(profile, true);
    release.privateDirectory(path.dirname(file), true);
    const stat = fs.lstatSync(file);
    if (stat.uid !== process.getuid() || stat.mode & 0o077) throw Error('Private application record required');
  }
  return release.regularFile(file, limit);
}
function readActivation(profile) {
  const file = activationFile(profile);
  if (!fs.existsSync(file)) return null;
  const value = JSON.parse(privateRecord(file, profile, 8192).toString('utf8'));
  if (!value || Object.keys(value).sort().join(',') !== 'bootPid,previous,selection' ||
      !Number.isSafeInteger(value.bootPid) || value.bootPid < 0) throw Error('Invalid application activation');
  validateSelection(value.selection);
  if (value.previous !== null) validateSelection(value.previous);
  return value;
}
function beginApplicationBoot(profile, baseline) {
  const pending = readActivation(profile);
  if (!pending) return;
  const current = readSelection(profile);
  if (JSON.stringify(current) === JSON.stringify(pending.previous)) {
    fs.unlinkSync(activationFile(profile));
    return;
  }
  if (JSON.stringify(current) !== JSON.stringify(pending.selection)) throw Error('Application activation selection changed');
  if (pending.bootPid !== 0 || pending.selection.nativeFingerprint !== baseline.fingerprint) {
    // An unacknowledged prior startup gets one rollback on its next normal
    // launch. The previous application is reverified by the sealed loader.
    if (pending.previous) selectApplication(profile, pending.previous);
    else fs.unlinkSync(selectionFile(profile));
    fs.unlinkSync(activationFile(profile));
    return;
  }
  writePrivate(activationFile(profile), { ...pending, bootPid: process.pid });
}
function cancelApplicationActivation(profile) {
  const pending = readActivation(profile);
  if (!pending || pending.bootPid !== 0 || JSON.stringify(readSelection(profile)) !== JSON.stringify(pending.selection))
    throw Error('Only the original not-yet-started application activation may be cancelled');
  if (pending.previous) selectApplication(profile, pending.previous);
  else fs.unlinkSync(selectionFile(profile));
  fs.unlinkSync(activationFile(profile));
}
function readSelection(profile) {
  const file = selectionFile(profile);
  if (!fs.existsSync(file)) return null;
  return validateSelection(JSON.parse(privateRecord(file, profile, 4096).toString('utf8')));
}
function selectedApplication({ profile, nativeRoot, publicKey, baseline }, selection = readSelection(profile)) {
  if (!selection) return null;
  // A later native update starts its own bundled application. Retain the old
  // selector for rollback, but never execute it against a different native ABI.
  if (selection.nativeFingerprint !== baseline.fingerprint) return null;
  release.publicKey(publicKey);
  const root = path.join(releaseDirectory(profile), selection.release);
  const verified = release.verifyRuntimeDirectory(root, publicKey, baseline, nativeRoot, profile, process.platform === 'win32');
  if (verified.manifest.source !== selection.source) throw Error('Application source differs');
  const bytes = release.regularFile(verified.entryPath);
  const entry = verified.manifest.files.find(file => file.path === release.ENTRY);
  if (!entry || bytes.length !== entry.bytes || release.sha(bytes) !== entry.sha256)
    throw Error('Application entry changed before compilation');
  return { ...verified, bytes };
}
async function prepareApplication({ archive, archiveSha256, profile, nativeRoot, publicKey, baseline }) {
  const staged = await release.stageRuntimeRelease({ archive,
    directory: releaseDirectory(profile), profileRoot: profile,
    nativeRoot, publicKey, baseline }, archiveSha256, process.platform === 'win32');
  return validateSelection({ kind: 'aglit-computer-use-application-v1', release: path.basename(staged.root),
    source: staged.manifest.source, nativeFingerprint: baseline.fingerprint });
}
// The last restart decision for a signed application activation, so a host
// (the Staging fast lane) records why an activation was deferred, not a guess.
function deferralFile(profile) { return path.join(profile, 'deploy', 'computer-use-application-deferral.json'); }
function recordApplicationDeferral(profile, outcome, result) {
  try {
    const file = deferralFile(profile);
    release.privateSubdirectory(profile, path.dirname(file));
    const text = value => typeof value === 'string' ? value.slice(0, 2000) : undefined;
    writePrivate(file, { version: 1, at: new Date().toISOString(), outcome, reason: text(result?.busyReason),
      since: text(result?.busySince), detail: text(result?.busyDetail) || text(result?.message) });
  } catch (error) { console.warn('[ComputerUseUpdate] Could not record the application restart decision', error); }
}
function applicationStatus(options) {
  const selected = selectedApplication(options);
  const pending = readActivation(options.profile);
  return { supported: Boolean(options.publicKey), nativeFingerprint: options.baseline.fingerprint,
    ...(options.windowsStagingApplicationVersion ? {
      windowsStagingApplicationVersion: options.windowsStagingApplicationVersion,
      runtimeReleaseKeyId: options.baseline.runtimeReleaseKeyId,
    } : {}),
    activationPending: Boolean(pending && pending.selection.nativeFingerprint === options.baseline.fingerprint),
    source: selected?.manifest.source || options.baseline.gitCommit,
    release: selected ? path.basename(selected.root) : null };
}
function createApplicationControl(options) {
  let prepared = null;
  return async input => {
    if (input.action === 'application-status') return applicationStatus(options);
    if (input.action === 'application-accept') {
      const pending = readActivation(options.profile), current = applicationStatus(options);
      if (current.source !== input.source || pending && (pending.bootPid !== process.pid || pending.selection.source !== input.source))
        throw Error('Application startup acknowledgement differs');
      if (pending) fs.unlinkSync(activationFile(options.profile));
      return { accepted: true, source: current.source, pid: process.pid };
    }
    if (!/^[a-f0-9]{64}$/.test(input.archive_sha256 || '')) throw Error('Application archive checksum required');
    const archive = path.join(options.profile, 'deploy', 'application-updates', input.archive_sha256 + '.runtime.gz');
    if (process.platform === 'win32')
      require('../api/src/services/deploy/runtime-release-windows-custody.cjs').verify(path.dirname(archive), options.profile, { file: archive, privateFiles: true });
    if (input.action === 'application-prepare') {
      const selection = await prepareApplication({ ...options, archive, archiveSha256: input.archive_sha256 });
      prepared = { archive: input.archive_sha256, selection };
      return { prepared: true, ...selection };
    }
    if (input.action !== 'application-activate' || prepared?.archive !== input.archive_sha256)
      throw Error('Prepare this signed application before activation');
    // The native relaunch checkpoints and retires active turns for recovery.
    // Reverify every byte against the sealed key/native baseline immediately
    // before committing the selector. A failed candidate leaves the current one.
    const selection = await prepareApplication({ ...options, archive, archiveSha256: input.archive_sha256 });
    if (JSON.stringify(selection) !== JSON.stringify(prepared.selection)) throw Error('Prepared application changed');
    const current = readSelection(options.profile);
    if (readActivation(options.profile)) throw Error('Finish the previous application activation first');
    writePrivate(activationFile(options.profile), { selection, previous: current, bootPid: 0 });
    try { selectApplication(options.profile, selection); options.relaunch(); }
    catch (error) {
      if (current) selectApplication(options.profile, current);
      else if (fs.existsSync(selectionFile(options.profile))) fs.unlinkSync(selectionFile(options.profile));
      fs.unlinkSync(activationFile(options.profile));
      throw error;
    }
    prepared = null;
    return { activated: true, source: selection.source, release: selection.release };
  };
}
function selectApplication(profile, selection) {
  validateSelection(selection);
  release.privateSubdirectory(profile, path.join(profile, 'deploy'));
  writePrivate(selectionFile(profile), selection);
}
module.exports = { releaseDirectory, recordApplicationDeferral, validateSelection, readSelection, selectedApplication, prepareApplication, selectApplication, applicationStatus, createApplicationControl, beginApplicationBoot, cancelApplicationActivation };
