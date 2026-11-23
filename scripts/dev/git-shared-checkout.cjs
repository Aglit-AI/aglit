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
      if (alive || attempt) throw Error(`${name} is held by pid ${owner?.pid ?? 'unknown'}; retry when it finishes`);
      fs.rmSync(lock, { recursive: true, force: true });
    }
  }
  throw Error(`Could not take ${name}`);
}

// Path leases: a short claim on specific files while a sync resolves them.
// Git cannot stop an editor from writing a file; the shared tooling
// (commit-owned-paths.cjs, advance-shared-checkout.cjs) refuses leased paths
// and names the holder, so a sync never has to pause the whole checkout.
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
  const wanted = new Set(paths);
  return listLeases(gitDir).filter(lease => lease.id !== ownLeaseId && lease.paths.some(file => wanted.has(file)));
}

function describeLease(lease, paths) {
  const held = paths ? lease.paths.filter(file => paths.includes(file)) : lease.paths;
  return `Dev sync in progress: ${held.join(', ')} leased by ${lease.owner} (${lease.reason}) until ${lease.expires_at}; retry after it is released`;
}

function acquireLease(gitDir, { paths, owner, reason, ttlMs = 15 * 60_000 }) {
  if (!paths.length) throw Error('List the paths to lease');
  const release = acquireLock(gitDir, 'aglit-lease.lock');
  try {
    const held = leaseConflicts(gitDir, paths);
    if (held.length) throw Error(describeLease(held[0], paths));
    const now = Date.now();
    const lease = { id: require('node:crypto').randomUUID(), paths: [...new Set(paths)], owner: String(owner).slice(0, 200),
      reason: String(reason).slice(0, 200), created_at: new Date(now).toISOString(), expires_at: new Date(now + ttlMs).toISOString() };
    fs.mkdirSync(path.join(gitDir, LEASES), { recursive: true });
    const file = path.join(gitDir, LEASES, `${lease.id}.json`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(lease));
    fs.renameSync(`${file}.tmp`, file);
    return lease;
  } finally { release(); }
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

module.exports = {
  GIT, ZERO, createGit, repoRoot, changedEntries, diskState, mergeBlobs, writeIndexInfo, acquireLock,
  listLeases, leaseConflicts, describeLease, acquireLease, releaseLease, staleFiles,
};
