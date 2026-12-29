'use strict';
// Release a candidate's local build outputs once the step that publishes it confirms
// (AGLE-338; Allen, 2026-11-29: "Each candidate should run through the build and be
// released after for the next build. Ideally we have a workflow step to upload to the
// store that then deletes the old build").
//
// A publish step (npm, App Store Connect, TestFlight, Google Play, a Staging or
// Production release) runs in its candidate's reusable build lane. When its own
// command receipt confirms success, the git-ignored build-output directories in that
// lane are deleted, so the next candidate starts clean and published builds never pile
// up. Rollback copies are not kept in the lane: they live in each release store
// (current + previous), which this module never touches. This ledger records the two
// newest publications per lane for audit.
//
// Fail closed. Nothing is deleted without a confirmed success receipt bound to this
// attempt, while a later step of the same run still needs the lane (for example a
// Production deploy waiting at its gate: an in-flight candidate keeps its build),
// while any other run's unclosed step uses the lane, or when a newer candidate has
// already taken the lane. Only ignored directories with a known build-output name
// are removed. Tracked, untracked and ignored files, dependencies (node_modules) and
// anything outside the lane are always kept. Regenerable lane caches (Gradle build
// cache and transforms, Nx) are pruned only under measured disk pressure.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const KIND = 'pipeline-step-release-v1';
const PUBLISH_SCRIPT = /^(?:deploy(?::[a-z0-9]+)*|publish(?::[a-z0-9]+)*|staging:update|submission:deploy|store:mac:(?:upload|release)|desktop:staging-application-apply|desktop:windows-staging-application-local)$/;
const NON_PUBLISH_SCRIPT = /(?:^|:)(?:build|prepare|verify|check|test|lint|dry-run)(?:$|:)/;
const PUBLISH_SHELL = new Set([
  'node ../cli/bin/aglit.cjs server deploy staging --apply',
  'pnpm run build && pnpm run deploy',
]);
// Regenerable build outputs only. Dependency installs (node_modules, Pods) and
// toolchain caches are pruned under measured pressure by the storage collector instead.
const OUTPUT_NAMES = new Set(['build', 'dist', 'out', '.build', 'target', 'DerivedData', '.cxx', '.next', '.turbo', '.expo', '.output', 'coverage', 'release-output', 'intermediates']);
const OUTPUT_PATHS = new Set(['packages/desktop-app/dist-remote-access', 'packages/public-api/remote-access-dist']);
const KEEP_SEGMENTS = new Set(['node_modules', '.git', '.pnpm-store', 'Pods', '.gradle']);
// Lane-local caches every build can recreate. Removed only below PRESSURE_FREE_BYTES.
const PRESSURE_CACHES = ['.nx', '.gradle-local/caches/build-cache-1', '.gradle-local/caches/*/transforms'];
const PRESSURE_FREE_BYTES = 25 * 1000 ** 3;
const LEDGER_LIMIT = 20;

function isPublishStep(node) {
  if (!node || typeof node !== 'object' || node.agent) return false;
  if (node.shellCommand) return PUBLISH_SHELL.has(node.shellCommand);
  return PUBLISH_SCRIPT.test(node.command) && !NON_PUBLISH_SCRIPT.test(node.command);
}

function publishConfirmed(receipt, attempt) {
  return !!receipt && typeof receipt === 'object' && receipt.status === 'succeeded' && receipt.closureConfirmed === true &&
    typeof attempt?.token === 'string' && receipt.token === attempt.token &&
    receipt.executionStarted === true && receipt.exitCode === 0;
}

// The publisher ran locally. A step explicitly assigned to a different
// employee uses its own checkout. Keep ambiguous placements and any step
// that already used this controller's local checkout.
function mayUsePublisherRunner(publisher, other, command) {
  return !publisher?.employeeId || !other?.employeeId || publisher.employeeId === other.employeeId ||
    command.attempts.some(attempt => attempt.kind !== 'remote');
}

function publisherLaneSettled(run, publisher, laneOf) {
  const lane = laneOf(publisher);
  const settled = new Set(['succeeded', 'skipped', 'superseded']);
  return run.commands.every(command => {
    const node = run.nodes.find(item => item.key === command.id);
    return node && (laneOf(node) !== lane || !mayUsePublisherRunner(publisher, node, command) ||
      settled.has(command.status) && command.attempts.every(attempt => attempt.closureConfirmed === true));
  });
}

function git(lane, args) {
  return execFileSync('git', ['-C', lane, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
}

function kilobytes(target) {
  if (process.platform === 'win32') return null;
  try { return Number(execFileSync('du', ['-skx', target], { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'ignore'] }).split(/\s/)[0]); }
  catch { return null; }
}

// Ignored build-output directories in the lane, relative to it. `--directory` folds
// an ignored directory into one entry, so nothing inside node_modules is listed.
function outputDirectories(lane, run = git) {
  const listed = run(lane, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']).split('\0').filter(Boolean);
  const rows = [];
  for (const entry of listed) {
    if (!entry.endsWith('/')) continue;
    const parts = entry.slice(0, -1).split('/');
    if (entry.includes('\\') || parts.some(part => !part || part === '.' || part === '..' || KEEP_SEGMENTS.has(part))) continue;
    if (!OUTPUT_NAMES.has(parts.at(-1)) && !OUTPUT_PATHS.has(parts.join('/'))) continue;
    rows.push(parts.join('/'));
  }
  return rows;
}

function readLedger(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value?.kind === KIND && Array.isArray(value.releases)) return value;
  } catch { /* A missing or damaged ledger starts over; it never authorizes deletion. */ }
  return { kind: KIND, releases: [] };
}

function writeLedger(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 1) + '\n', { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function freeBytes(target) {
  try { const s = fs.statfsSync(target); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

// Expand PRESSURE_CACHES inside the lane (one `*` segment at most), real directories only.
function pressureCacheDirectories(lane) {
  const rows = [];
  for (const pattern of PRESSURE_CACHES) {
    const parts = pattern.split('/');
    let bases = [lane];
    for (const part of parts) {
      const next = [];
      for (const base of bases) {
        if (part === '*') { try { for (const name of fs.readdirSync(base)) next.push(path.join(base, name)); } catch { /* absent */ } }
        else next.push(path.join(base, part));
      }
      bases = next;
    }
    for (const candidate of bases) {
      try { const s = fs.lstatSync(candidate); if (s.isDirectory() && !s.isSymbolicLink()) rows.push(path.relative(lane, candidate).split(path.sep).join('/')); } catch { /* absent */ }
    }
  }
  return rows;
}

/**
 * @param {object} input
 * @param {string} input.lane absolute reusable build lane (the step's buildDirectory)
 * @param {object} input.node pipeline step definition
 * @param {object} input.attempt the step attempt (token)
 * @param {object} input.receipt the attempt's own receipt.json
 * @param {string} input.runId
 * @param {string} input.sourceCommit the candidate commit this run admitted
 * @param {boolean} input.laneSettled true once every other step of this run in this lane has closed
 * @param {boolean} input.laneHeld true while another run's unclosed step uses the lane
 * @param {number} [input.freeBytes] measured free bytes on the lane's volume (measured when omitted)
 * @param {string} [input.ledgerFile] defaults to <lane>/../step-release.json
 * @param {boolean} [input.dryRun]
 */
function releasePublishedOutputs(input) {
  const { lane, node, attempt, receipt, runId, sourceCommit, laneHeld, laneSettled, dryRun = false, now = () => new Date().toISOString(), runGit = git } = input || {};
  const result = { kind: KIND, runId, step: node?.key || node?.id, lane, state: 'retained', removed: [], freedKilobytes: 0, pressure: false };
  const retained = reason => ({ ...result, reason });
  if (process.env.AGLIT_PIPELINE_STEP_RELEASE === '0') return retained('disabled');
  if (!isPublishStep(node)) return { ...result, state: 'skipped', reason: 'not-a-publish-step' };
  if (!publishConfirmed(receipt, attempt)) return retained('publish-unconfirmed');
  // A later step of this run (often a gated Production deploy) still uses this build.
  if (laneSettled !== true) return retained('later-steps-pending');
  if (laneHeld !== false) return retained('lane-in-use');
  if (typeof lane !== 'string' || !path.isAbsolute(lane) || path.normalize(lane) !== lane) return retained('lane-path-invalid');
  if (!/^[a-f0-9]{40}$/.test(String(sourceCommit))) return retained('candidate-unknown');
  let real;
  try {
    const stat = fs.lstatSync(lane);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return retained('lane-unavailable');
    real = fs.realpathSync(lane);
  } catch { return retained('lane-unavailable'); }
  let head;
  try {
    const top = runGit(lane, ['rev-parse', '--show-toplevel']).trim();
    if (fs.realpathSync(top) !== real) return retained('lane-not-a-checkout');
    head = runGit(lane, ['rev-parse', 'HEAD']).trim();
  } catch { return retained('lane-not-a-checkout'); }
  // A newer candidate already took this lane; its outputs are not ours to release.
  if (head !== sourceCommit) return retained('lane-moved-to-newer-candidate');
  let directories, tracked;
  try {
    directories = outputDirectories(lane, runGit);
    tracked = runGit(lane, ['ls-files', '--cached', '-z']).split('\0');
  } catch { return retained('lane-inventory-unavailable'); }
  const free = Number.isFinite(input.freeBytes) ? input.freeBytes : freeBytes(lane);
  if (Number.isFinite(free) && free < PRESSURE_FREE_BYTES) {
    result.pressure = true;
    for (const relative of pressureCacheDirectories(lane)) if (!directories.includes(relative)) directories.push(relative);
  }
  for (const relative of directories) {
    if (tracked.some(file => file === relative || file.startsWith(relative + '/'))) continue;
    const target = path.join(lane, ...relative.split('/'));
    let stat;
    try { stat = fs.lstatSync(target); } catch { continue; }
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
    let resolved;
    try { resolved = fs.realpathSync(target); } catch { continue; }
    if (resolved !== path.join(real, ...relative.split('/'))) continue;
    const size = kilobytes(target);
    if (!dryRun) {
      try { fs.rmSync(target, { recursive: true, force: true, maxRetries: 2 }); }
      catch (error) { result.removed.push({ path: relative, kilobytes: size, state: 'failed', error: String(error?.code || error?.message || error).slice(0, 200) }); continue; }
      if (fs.existsSync(target)) { result.removed.push({ path: relative, kilobytes: size, state: 'failed', error: 'still-present' }); continue; }
    }
    result.removed.push({ path: relative, kilobytes: size, state: dryRun ? 'would-remove' : 'removed' });
    if (Number.isFinite(size)) result.freedKilobytes += size;
  }
  result.state = result.removed.some(row => row.state === 'failed') ? 'partial' : dryRun ? 'would-release' : 'released';
  const ledgerFile = input.ledgerFile || path.join(path.dirname(lane), 'step-release.json');
  try {
    const ledger = readLedger(ledgerFile);
    const entry = { at: now(), runId, sourceCommit, step: result.step, state: result.state, freedKilobytes: result.freedKilobytes, removed: result.removed.length };
    ledger.releases = [entry, ...ledger.releases.filter(row => row.runId !== runId || row.step !== result.step)].slice(0, LEDGER_LIMIT);
    // Current and previous publications of this lane, for rollback bookkeeping.
    ledger.published = ledger.releases.filter(row => row.state === 'released' || row.state === 'partial').slice(0, 2)
      .map(({ at, runId: id, sourceCommit: commit, step }) => ({ at, runId: id, sourceCommit: commit, step }));
    if (!dryRun) writeLedger(ledgerFile, ledger);
  } catch (error) { result.ledgerError = String(error?.message || error).slice(0, 200); }
  return result;
}

module.exports = { KIND, OUTPUT_NAMES, PRESSURE_FREE_BYTES, isPublishStep, publishConfirmed, mayUsePublisherRunner,
  publisherLaneSettled, outputDirectories, pressureCacheDirectories, releasePublishedOutputs };
