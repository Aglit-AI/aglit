'use strict';
// Shared helpers for scripts that change a checkout other agents are editing.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const GIT = fs.existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git';
const ZERO = '0000000000000000000000000000000000000000';

function createGit(cwd, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  const run = (args, { input, raw = false, allowFail = false } = {}) => {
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

module.exports = { GIT, ZERO, createGit, repoRoot, changedEntries, diskState, mergeBlobs, writeIndexInfo, acquireLock };
