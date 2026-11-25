#!/usr/bin/env node
'use strict';
// Leader side of commit-via-leader.cjs. Git runs only on the project's home
// computer (the leader). Employees on other computers work in the same folder
// through the project share, which hides .git, and ask the leader to commit.
//
//   node scripts/dev/commit-request-server.cjs          serve until stopped
//   node scripts/dev/commit-request-server.cjs --once   answer what is waiting, then exit
//
// A request is one JSON file in tmp/commit-requests/ (git-ignored, shared).
// Who can put a file there: a process on this computer, or a computer the
// project share admitted (enrolled, and a member of this project; see
// project-smb-session.ts). This script adds no other way in and no credential.
//
// It does exactly these things for the paths a request names, never a command
// the request supplies:
//   commit  wait until this computer's copy of every path has the sha256 the
//           requester saw, then run commit-owned-paths.cjs for those paths
//   status, diff, log, blame   read-only git output for those paths
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT = fs.realpathSync(path.resolve(__dirname, '..', '..'));
const DIR = path.join(ROOT, 'tmp', 'commit-requests');
const REQUEST = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.request\.json$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/;
const SESSION_KEYS = ['AGLIT_SESSION_ID', 'CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID'];
const OPERATIONS = ['commit', 'status', 'diff', 'log', 'blame'];
const MATCH_WAIT_MS = 60_000;
const KEEP_MS = 60 * 60 * 1000;
const MAX_OUTPUT = 1024 * 1024;

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The sha256 of the file on disk, or null when it is absent (a deletion).
function fileHash(file) {
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
  if (stat.isSymbolicLink()) return createHash('sha256').update(fs.readlinkSync(file)).digest('hex');
  if (!stat.isFile()) throw Error('not a file');
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

// Repo-relative, forward slashes, inside the project, never .git or this queue.
function checkedPaths(paths) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 200) throw Error('Name between 1 and 200 paths.');
  return paths.map(value => {
    const parts = typeof value === 'string' ? value.split('/') : [];
    if (!value || value.length > 1000 || /[\0\r\n\\]/.test(value) || /^[-:]/.test(value) ||
        parts.some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git') ||
        path.isAbsolute(value) || value.toLowerCase().startsWith('tmp/commit-requests'))
      throw Error(`Not a path inside the project: ${JSON.stringify(value)}`);
    // A symlinked folder must not lead a commit outside the project.
    let folder = path.dirname(path.join(ROOT, value));
    while (!fs.existsSync(folder)) folder = path.dirname(folder);
    const real = fs.realpathSync(folder);
    if (real !== ROOT && !real.startsWith(ROOT + path.sep)) throw Error(`Path leaves the project: ${value}`);
    return value;
  });
}

function git(args) {
  const result = spawnSync('git', ['--no-pager', ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' } });
  if (result.error) throw result.error;
  return { ok: result.status === 0, output: (result.stdout + result.stderr).slice(0, MAX_OUTPUT) };
}

function waitForMatch(paths, hashes) {
  if (!hashes || typeof hashes !== 'object') throw Error('The request carries no sha256 for its paths.');
  const deadline = Date.now() + MATCH_WAIT_MS;
  for (;;) {
    const differing = paths.filter(file => {
      const claimed = hashes[file];
      if (claimed !== null && !/^[a-f0-9]{64}$/.test(String(claimed))) throw Error(`The request has no valid sha256 for ${file}.`);
      let mine;
      try { mine = fileHash(path.join(ROOT, file)); } catch { mine = 'unreadable'; }
      return mine !== claimed;
    });
    if (!differing.length) return;
    if (Date.now() >= deadline) throw Error(
      `Not committed. After ${MATCH_WAIT_MS / 1000} s the leader's copy still differs from what you sent for:\n  ` +
      differing.join('\n  ') + '\nSomeone else changed these files, or your change has not reached the leader. Look at the files again and retry.');
    sleep(1000);
  }
}

function commit(request, paths) {
  const branch = request.branch;
  if (typeof branch !== 'string' || !REF.test(branch)) throw Error('Name the branch to commit to.');
  if (request.base != null && !REF.test(request.base)) throw Error('Invalid base.');
  if (typeof request.message !== 'string' || !request.message.trim() || request.message.length > 100_000) throw Error('A commit message is required.');
  const env = { ...process.env };
  for (const key of SESSION_KEYS) {
    delete env[key];
    const value = request.session?.[key];
    if (value != null) { if (!SESSION_ID.test(String(value))) throw Error(`Invalid ${key}.`); env[key] = String(value); }
  }
  if (!SESSION_KEYS.some(key => env[key])) throw Error('The request names no chat session, so the commit could not be linked to its chat.');
  waitForMatch(paths, request.sha256);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-commit-request-'));
  try {
    const messageFile = path.join(folder, 'message.txt');
    fs.writeFileSync(messageFile, request.message);
    const args = [path.join(__dirname, 'commit-owned-paths.cjs'), '--branch', branch,
      ...(request.base ? ['--base', request.base] : []), '-F', messageFile, '--', ...paths];
    const result = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
    const output = ((result.stdout ?? '') + (result.stderr ?? '')).slice(0, MAX_OUTPUT);
    if (result.status !== 0) return { ok: false, error: output.trim() || 'commit-owned-paths.cjs failed.' };
    return { ok: true, output, commit: /^Pushed ([a-f0-9]{40}) to /m.exec(output)?.[1] ?? null };
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
}

function answer(request) {
  if (!request || request.version !== 1 || !OPERATIONS.includes(request.operation)) throw Error('Unknown request. Supported: ' + OPERATIONS.join(', ') + '.');
  const paths = checkedPaths(request.paths);
  if (request.operation === 'commit') return commit(request, paths);
  const base = request.base ?? 'HEAD';
  if (!REF.test(base)) throw Error('Invalid base.');
  if (request.operation === 'status') return git(['status', '--porcelain=v1', '--', ...paths]);
  if (request.operation === 'diff') return git(['diff', '--no-ext-diff', '--no-textconv', base, '--', ...paths]);
  if (request.operation === 'log') return git(['log', '-n', '20', '--no-ext-diff', '--format=%h %ad %an%n    %s', '--date=short', base, '--', ...paths]);
  if (paths.length !== 1) throw Error('blame takes one path.');
  return git(['blame', '--date=short', base, '--', paths[0]]);
}

function writeJson(file, value) {
  const temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value, null, 1) + '\n');
  fs.renameSync(temporary, file);
}

function serveWaiting() {
  for (const name of fs.readdirSync(DIR)) {
    const file = path.join(DIR, name);
    const match = REQUEST.exec(name);
    if (!match) {
      // Old answers and abandoned temporary files.
      try { if (name !== 'server.json' && Date.now() - fs.lstatSync(file).mtimeMs > KEEP_MS) fs.rmSync(file, { force: true }); } catch { /* gone */ }
      continue;
    }
    const resultFile = path.join(DIR, match[1] + '.result.json');
    let result;
    try {
      const stat = fs.lstatSync(file);
      if (fs.existsSync(resultFile)) { if (Date.now() - stat.mtimeMs > KEEP_MS) { fs.rmSync(file, { force: true }); fs.rmSync(resultFile, { force: true }); } continue; }
      if (!stat.isFile() || stat.size > 1024 * 1024) throw Error('Invalid request file.');
      const request = JSON.parse(fs.readFileSync(file, 'utf8'));
      console.log(`${new Date().toISOString()} ${match[1]} ${request?.operation} from ${String(request?.from ?? 'unknown').slice(0, 80)}: ${JSON.stringify(request?.paths)?.slice(0, 400)}`);
      result = answer(request);
    } catch (error) { result = { ok: false, error: error.message }; }
    console.log(`${new Date().toISOString()} ${match[1]} ${result.ok ? 'ok ' + (result.commit ?? '') : 'refused: ' + String(result.error).split('\n')[0]}`);
    writeJson(resultFile, { ...result, answered_at: new Date().toISOString() });
  }
}

function main() {
  if (!fs.existsSync(path.join(ROOT, '.git'))) throw Error('Run this on the project\'s home computer: this folder has no .git.');
  if (git(['check-ignore', '-q', 'tmp/commit-requests/x']).ok !== true) throw Error('tmp/ must stay git-ignored.');
  fs.mkdirSync(DIR, { recursive: true });
  const once = process.argv.includes('--once');
  let beat = 0;
  for (;;) {
    // Requesters read this to tell a stopped service from a slow one. Written in
    // place and seldom: the project share cannot open a file that keeps being replaced.
    if (Date.now() - beat > 15_000) {
      fs.writeFileSync(path.join(DIR, 'server.json'), JSON.stringify({ host: os.hostname(), pid: process.pid, alive_at: new Date().toISOString() }) + '\n');
      beat = Date.now();
    }
    serveWaiting();
    if (once) return;
    sleep(1000);
  }
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(`commit-request-server: ${error.message}`); process.exit(1); }
}
module.exports = { fileHash, DIR, ROOT, OPERATIONS };
