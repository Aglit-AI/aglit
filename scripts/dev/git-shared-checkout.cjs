'use strict';
// Shared helpers for scripts that change a checkout other agents are editing.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const GIT = fs.existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git';
const ZERO = '0000000000000000000000000000000000000000';

// `hooks: false` runs Git without repository hooks. The desktop app uses it so a
// synced project's files can never run code on the owner's computer.
function createGit(cwd, extraEnv = {}, { hooks = true } = {}) {
  const env = { ...process.env, ...extraEnv };
  const prefix = hooks ? [] : ['-c', `core.hooksPath=${path.join(os.tmpdir(), 'aglit-no-git-hooks')}`];
  const run = (rawArgs, { input, raw = false, allowFail = false } = {}) => {
    const args = [...prefix, ...rawArgs];
    const result = spawnSync(GIT, args, {
      cwd, env, input, maxBuffer: 1 << 30, encoding: raw ? 'buffer' : 'utf8',
    });
    if (result.error) throw result.error;
    if (result.status !== 0 && !allowFail) {
      const stderr = Buffer.isBuffer(result.stderr) ? result.stderr.toString() : result.stderr;
      throw Error(`git ${args.join(' ')} failed (${result.status}): ${String(stderr).trim()}`);
    }
    return allowFail ? result : result.stdout;
  };
  const text = (args, options) => String(run(args, options)).trim();
  return { run, text, env, cwd };
}

function repoRoot(cwd = process.cwd()) {
  return execFileSync(GIT, ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim();
}

/** Raw diff between two trees: [{oldMode,newMode,oldBlob,newBlob,status,path}]. */
function changedEntries(git, from, to) {
  const out = git.run(['diff-tree', '-r', '-z', '--no-renames', '--raw', from, to], { raw: true });
  const parts = out.toString('utf8').split('\0');
  const entries = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i];
    if (!meta) break;
    const [oldMode, newMode, oldBlob, newBlob, status] = meta.slice(1).split(' ');
    entries.push({ oldMode, newMode, oldBlob, newBlob, status: status[0], path: parts[i + 1] });
  }
  return entries;
}

/** Blob ID and mode of what is on disk now, or null when the path is absent. */
function diskState(git, root, file) {
  const full = path.join(root, file);
  let stat;
  try { stat = fs.lstatSync(full); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    const blob = git.text(['hash-object', '--stdin'], { input: fs.readlinkSync(full) });
    return { blob, mode: '120000' };
  }
  if (!stat.isFile()) return { blob: 'not-a-file', mode: 'other' };
  const blob = git.text(['hash-object', '--path', file, full]);
  return { blob, mode: stat.mode & 0o111 ? '100755' : '100644' };
}

/** Three-way merge of blobs; returns {clean, content}. `ours` may be a disk path. */
function mergeBlobs(git, { base, ours, oursFile, theirs, label }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-merge-'));
  try {
    const write = (name, blob) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, blob && blob !== ZERO ? git.run(['cat-file', 'blob', blob], { raw: true }) : '');
      return file;
    };
    const baseFile = write('base', base);
    const theirsFile = write('theirs', theirs);
    const mineFile = oursFile ? path.join(dir, 'ours') : write('ours', ours);
    if (oursFile) fs.copyFileSync(oursFile, mineFile);
    const result = git.run(
      ['merge-file', '-p', '-L', `${label} (local)`, '-L', `${label} (base)`, '-L', `${label} (incoming)`,
        mineFile, baseFile, theirsFile],
      { raw: true, allowFail: true }
    );
    return { clean: result.status === 0, content: result.stdout };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeIndexInfo(git, lines) {
  if (!lines.length) return;
  git.run(['update-index', '-z', '--index-info'], { input: lines.join('\0') + '\0' });
}

/** Directory lock that works on macOS (no flock binary) and survives crashes. */
function acquireLock(gitDir, name) {
  const lock = path.join(gitDir, name);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'owner'), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      return () => fs.rmSync(lock, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let owner = null;
      try { owner = JSON.parse(fs.readFileSync(path.join(lock, 'owner'), 'utf8')); } catch {}
      let alive = false;
      if (owner?.pid) { try { process.kill(owner.pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; } }
      // The holder creates the directory and then writes its owner file; a lock with
      // no readable owner yet is being taken right now, not abandoned, unless it is old.
      else {
        let age = Infinity;
        try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch { continue; }
        alive = age < 30_000;
      }
      if (alive || attempt) throw Error(`${name} is held by pid ${owner?.pid ?? 'unknown'}; retry when it finishes`);
      fs.rmSync(lock, { recursive: true, force: true });
    }
  }
  throw Error(`Could not take ${name}`);
}

// Advisory path ownership routes follow-ups; it never blocks other writers.
const LEASES = 'aglit-path-leases';

function listLeases(gitDir, now = Date.now()) {
  const dir = path.join(gitDir, LEASES);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const leases = [];
  for (const name of names) {
    if (!/^[0-9a-f-]{36}\.json$/.test(name)) continue;
    try {
      const lease = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (Date.parse(lease.expires_at) > now && Array.isArray(lease.paths)) leases.push(lease);
      else fs.rmSync(path.join(dir, name), { force: true });
    } catch { /* A partly written lease is ignored until it is complete. */ }
  }
  return leases;
}

function leaseConflicts(gitDir, paths, ownLeaseId) {
  // Ownership records route follow-ups; they never veto an edit or publication.
  return [];
}

function describeLease(lease, paths) {
  const held = paths ? lease.paths.filter(file => paths.includes(file)) : lease.paths;
  return `Dev sync in progress: ${held.join(', ')} leased by ${lease.owner} (${lease.reason}) until ${lease.expires_at}; retry after it is released`;
}

function acquireLease(gitDir, { paths, owner, reason, ttlMs = 15 * 60_000 }) {
  if (!paths.length) throw Error('List the paths to lease');
  // Unique advisory records need no exclusive path lock.
  {
    // Overlapping claims are allowed: these records are advisory.
    const now = Date.now();
    const lease = { id: require('node:crypto').randomUUID(), paths: [...new Set(paths)], owner: String(owner).slice(0, 200),
      reason: String(reason).slice(0, 200), created_at: new Date(now).toISOString(), expires_at: new Date(now + ttlMs).toISOString() };
    fs.mkdirSync(path.join(gitDir, LEASES), { recursive: true });
    const file = path.join(gitDir, LEASES, `${lease.id}.json`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(lease));
    fs.renameSync(`${file}.tmp`, file);
    return lease;
  }
}

function releaseLease(gitDir, id) {
  if (!/^[0-9a-f-]{36}$/.test(String(id))) throw Error('Lease ID required');
  fs.rmSync(path.join(gitDir, LEASES, `${id}.json`), { force: true });
}

/**
 * Files on disk that are byte-identical to the version before one of the last
 * `depth` first-parent commits that changed them: the checkout silently undoes
 * that commit (a branch moved without its files, or a stale copy was synced).
 */
function staleFiles(git, root, { depth = 40, limit = 2000 } = {}) {
  const dirty = git.run(['diff', '--name-only', '-z', '--no-renames', 'HEAD'], { raw: true })
    .toString('utf8').split('\0').filter(Boolean).slice(0, limit);
  if (!dirty.length) return [];
  const wanted = new Set(dirty);
  const previous = new Map();
  // One log call: each first-parent commit's raw changes against its first parent.
  const log = git.run(['log', '--first-parent', '-n', String(depth), '--diff-merges=first-parent', '--raw', '-z',
    '--no-renames', '--no-abbrev', '--format=%x01%H', 'HEAD'], { raw: true }).toString('utf8');
  let commit = '';
  const parts = log.split('\0');
  for (let i = 0; i < parts.length; i++) {
    let meta = parts[i];
    const marker = meta.lastIndexOf('\x01');
    if (marker >= 0) { commit = meta.slice(marker + 1, marker + 41); meta = meta.slice(marker + 41).replace(/^\n+/, ''); }
    if (!meta.startsWith(':')) continue;
    const file = parts[++i];
    const [, , oldBlob, , status] = meta.slice(1).split(' ');
    if (!wanted.has(file) || previous.has(file)) continue;
    previous.set(file, { commit, blob: status?.[0] === 'A' ? null : oldBlob });
  }
  const candidates = dirty.filter(file => previous.has(file));
  const present = candidates.filter(file => { try { return fs.lstatSync(path.join(root, file)).isFile(); } catch { return false; } });
  const hashes = present.length ? git.text(['hash-object', '--stdin-paths'], { input: present.map(file => path.join(root, file)).join('\n') }).split('\n') : [];
  const disk = new Map(present.map((file, index) => [file, hashes[index]]));
  const stale = [];
  for (const file of candidates) {
    const before = previous.get(file);
    const blob = disk.has(file) ? disk.get(file) : (fs.existsSync(path.join(root, file)) ? 'other' : null);
    if (blob === before.blob) stale.push({ path: file, commit: before.commit });
  }
  return stale;
}

// Publications: what each path's file held when commit-owned-paths last published
// it from this checkout. An agent often edits and publishes the same file again
// before the integration owner advances the checkout; HEAD then predates its own
// earlier commit, and a three-way merge against HEAD conflicts with that commit.
// The content it published from is the true base of the newer edit on disk.
const PUBLICATIONS = 'aglit-owned-publications.json';
const MAX_PUBLICATIONS = 2000;

/** acquireLock, waiting up to `timeoutMs` while another live process holds it. */
function waitForLock(gitDir, name, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { return acquireLock(gitDir, name); } catch (error) {
      if (!/is held by pid|Could not take/.test(error.message) || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 + Math.round(Math.random() * 50));
    }
  }
}

function withPublicationsLock(gitDir, fn) {
  const release = waitForLock(gitDir, 'aglit-publications.lock', 10_000);
  try { return fn(); } finally { release(); }
}

function readPublications(gitDir) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(gitDir, PUBLICATIONS), 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

/** Record [{path, mine, commit}]: `mine` is the blob the file held when `commit` published it. */
function recordPublications(gitDir, entries) {
  if (!entries.length) return;
  withPublicationsLock(gitDir, () => {
    const data = readPublications(gitDir);
    for (const { path: file, mine, commit } of entries) {
      delete data[file];
      data[file] = { mine, commit, at: new Date().toISOString() };
    }
    const keys = Object.keys(data);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_PUBLICATIONS))) delete data[key];
    const file = path.join(gitDir, PUBLICATIONS);
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(data));
    fs.renameSync(`${file}.${process.pid}.tmp`, file);
  });
}

/**
 * The blob `file` was last published from in this checkout, when that publication
 * is newer than `head` and already part of `tip`; otherwise null (HEAD is the base).
 */
function publishedBase(git, gitDir, file, head, tip) {
  const publication = readPublications(gitDir)[file];
  const applied = readAppliedPaths(gitDir)[file];
  const entries = [publication, applied && { mine: applied.blob, commit: applied.commit, at: applied.at }]
    .filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const ancestor = (a, b) => git.run(['merge-base', '--is-ancestor', a, b], { allowFail: true }).status === 0;
  for (const entry of entries) {
    if (!/^[a-f0-9]{40}$/.test(entry.commit ?? '') || !/^[a-f0-9]{40}$/.test(entry.mine ?? '')) continue;
    if (ancestor(entry.commit, head) || !ancestor(entry.commit, tip)) continue;
    if (git.run(['cat-file', '-e', entry.mine], { allowFail: true }).status === 0) return entry.mine;
  }
  return null;
}

// Per-file incoming bases already installed while HEAD waits on other paths.
// Tracking is recoverable metadata; retain malformed input for diagnosis without blocking Dev.
const APPLIED_PATHS = 'aglit-applied-paths.json';
function readAppliedPaths(gitDir) {
  const file = path.join(gitDir, APPLIED_PATHS);
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        Object.values(data).some(entry => !entry || typeof entry !== 'object' ||
          !/^[a-f0-9]{40}$/.test(entry.commit ?? '') || !/^[a-f0-9]{40}$/.test(entry.blob ?? '') ||
          !['000000', '100644', '100755', '120000', '160000'].includes(entry.mode)))
      throw Error('Invalid applied-path metadata');
    return data;
  } catch {
    const quarantine = `${file}.invalid-${Date.now()}-${process.pid}`;
    try { fs.renameSync(file, quarantine); console.warn(`Quarantined malformed Dev tracking metadata: ${quarantine}`); }
    catch (error) { if (error.code !== 'ENOENT') console.warn(`Could not quarantine Dev tracking metadata: ${error.message}`); }
    return {};
  }
}
function recordAppliedPaths(gitDir, entries) {
  const data = readAppliedPaths(gitDir);
  let changed = false;
  for (const entry of entries) {
    const previous = data[entry.path];
    if (previous?.blob === entry.blob && previous?.mode === entry.mode) continue;
    data[entry.path] = { ...entry, at: new Date().toISOString() };
    changed = true;
  }
  if (!changed) return;
  const file = path.join(gitDir, APPLIED_PATHS);
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data));
  fs.renameSync(temp, file);
}
function appliedChanges(git, gitDir, head, target) {
  const entries = new Map(changedEntries(git, head, target).map(entry => [entry.path, entry]));
  // A single publication can cover hundreds of paths. Reuse only confirmed
  // ancestry for this fixed HEAD, and still reconcile other paths individually.
  const ancestors = new Set();
  for (const [file, applied] of Object.entries(readAppliedPaths(gitDir))) {
    if (ancestors.has(applied.commit)) continue;
    if (git.run(['merge-base', '--is-ancestor', applied.commit, head], { allowFail: true }).status === 0) {
      ancestors.add(applied.commit);
      continue;
    }
    const line = git.text(['ls-tree', target, '--', file]);
    const fields = line ? line.split(/\s+/) : null;
    const newMode = fields?.[0] ?? '000000', newBlob = fields?.[2] ?? ZERO;
    // Include reversions to HEAD too: they are absent from HEAD..target.
    entries.set(file, { path: file, oldMode: applied.mode, oldBlob: applied.blob,
      // An applied version is a file baseline, independent of incoming ancestry.
      historyConflict: false, // An applied base outside target history is not a blocker.
      appliedCommit: applied.commit,
      newMode, newBlob, status: applied.blob === ZERO ? 'A' : newBlob === ZERO ? 'D' : 'M' });
  }
  return [...entries.values()];
}

module.exports = {
  readAppliedPaths, recordAppliedPaths, appliedChanges,
  GIT, ZERO, createGit, repoRoot, changedEntries, diskState, mergeBlobs, writeIndexInfo, acquireLock,
  listLeases, leaseConflicts, describeLease, acquireLease, releaseLease, staleFiles,
  recordPublications, publishedBase, waitForLock,
};
