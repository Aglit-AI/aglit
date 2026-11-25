#!/usr/bin/env node
'use strict';
// Commit from any computer that has the project open. Git runs only on the
// project's home computer (the leader); never clone the repository elsewhere.
//
//   node scripts/dev/commit-via-leader.cjs --branch dev-swarm -F message.txt -- path/a.ts path/b.ts
//   node scripts/dev/commit-via-leader.cjs status|diff|log|blame -- path/a.ts
//   options: --base <commit> (default: the leader checkout's HEAD)  -m <message>
//
// On the leader (this folder has .git) it runs commit-owned-paths.cjs or git
// directly. Anywhere else it sends the leader the paths, the message, your chat
// session and a sha256 of each file as you see it, through the project folder
// itself (tmp/commit-requests/), and prints the leader's answer: the commit, or
// why it refused. The leader commits only when its copy of every path matches
// your sha256. Leader side: commit-request-server.cjs.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { fileHash, DIR, ROOT, OPERATIONS } = require('./commit-request-server.cjs');

const SESSION_KEYS = ['AGLIT_SESSION_ID', 'CODEX_THREAD_ID', 'CLAUDE_CODE_SESSION_ID'];
const ANSWER_WAIT_MS = 6 * 60 * 1000;
const SERVER_STALE_MS = 90_000;
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function parseArgs(argv) {
  const opts = { operation: 'commit', branch: null, base: null, message: null, paths: [] };
  let i = 0;
  if (OPERATIONS.includes(argv[0])) opts.operation = argv[i++];
  for (; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { i++; break; }
    if (arg === '--branch') opts.branch = argv[++i];
    else if (arg === '--base') opts.base = argv[++i];
    else if (arg === '-m') opts.message = argv[++i];
    else if (arg === '-F') opts.message = fs.readFileSync(argv[++i], 'utf8');
    else throw Error(`Unknown argument: ${arg}`);
  }
  // Paths are given from where you stand; the leader gets them from the project root.
  opts.paths = argv.slice(i).map(value => {
    const relative = path.relative(ROOT, path.resolve(fs.realpathSync(process.cwd()), value)).split(path.sep).join('/');
    if (!relative || relative.startsWith('..')) throw Error(`Not a path inside the project: ${value}`);
    return relative;
  });
  if (!opts.paths.length) throw Error('List the paths after --');
  if (opts.operation === 'commit' && !opts.branch) throw Error('--branch <name> is required');
  if (opts.operation === 'commit' && !opts.message?.trim()) throw Error('A commit message (-m or -F) is required');
  return opts;
}

function onLeader(opts) {
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit' });
    process.exit(result.status ?? 1);
  };
  const base = opts.base ?? 'HEAD';
  if (opts.operation === 'commit') {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-commit-via-leader-'));
    const messageFile = path.join(folder, 'message.txt');
    fs.writeFileSync(messageFile, opts.message);
    const result = spawnSync(process.execPath, [path.join(__dirname, 'commit-owned-paths.cjs'), '--branch', opts.branch,
      ...(opts.base ? ['--base', opts.base] : []), '-F', messageFile, '--', ...opts.paths], { cwd: ROOT, stdio: 'inherit' });
    fs.rmSync(folder, { recursive: true, force: true });
    process.exit(result.status ?? 1);
  }
  if (opts.operation === 'status') run('git', ['--no-pager', 'status', '--porcelain=v1', '--', ...opts.paths]);
  if (opts.operation === 'diff') run('git', ['--no-pager', 'diff', base, '--', ...opts.paths]);
  if (opts.operation === 'log') run('git', ['--no-pager', 'log', '-n', '20', '--format=%h %ad %an%n    %s', '--date=short', base, '--', ...opts.paths]);
  run('git', ['--no-pager', 'blame', '--date=short', base, '--', ...opts.paths]);
}

// How long ago the leader's service last said it was alive; 0 when that cannot be read right now.
function serverAge() {
  try { return Date.now() - Date.parse(JSON.parse(fs.readFileSync(path.join(DIR, 'server.json'), 'utf8')).alive_at) || 0; }
  catch (error) { return error.code === 'ENOENT' ? Infinity : 0; }
}

function askLeader(opts) {
  const session = {};
  for (const key of SESSION_KEYS) if (process.env[key]) session[key] = process.env[key];
  const request = { version: 1, operation: opts.operation, paths: opts.paths, from: os.hostname(), sent_at: new Date().toISOString(),
    ...(opts.base ? { base: opts.base } : {}) };
  if (opts.operation === 'commit') {
    if (!Object.keys(session).length) throw Error('This shell names no chat session (AGLIT_SESSION_ID, CODEX_THREAD_ID or CLAUDE_CODE_SESSION_ID), so the commit could not be linked to your chat.');
    Object.assign(request, { message: opts.message, session, branch: opts.branch,
      sha256: Object.fromEntries(opts.paths.map(file => [file, fileHash(path.join(ROOT, file))])) });
  }
  const id = randomUUID();
  const requestFile = path.join(DIR, id + '.request.json');
  const resultFile = path.join(DIR, id + '.result.json');
  fs.mkdirSync(DIR, { recursive: true });
  // The leader only reads complete *.request.json files.
  fs.writeFileSync(requestFile + '.tmp', JSON.stringify(request));
  fs.renameSync(requestFile + '.tmp', requestFile);
  const deadline = Date.now() + ANSWER_WAIT_MS;
  let result;
  while (!result) {
    try { result = JSON.parse(fs.readFileSync(resultFile, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      const waited = Date.now() - (deadline - ANSWER_WAIT_MS);
      const stopped = waited > SERVER_STALE_MS && serverAge() > SERVER_STALE_MS;
      if (stopped || Date.now() > deadline) {
        fs.rmSync(requestFile, { force: true });
        throw Error(stopped
          ? 'Nothing was committed: the leader is not answering commit requests. On the project\'s home computer, start `node scripts/dev/commit-request-server.cjs`.'
          : 'Nothing is confirmed: the leader did not answer in time. Ask for `log` on these paths before retrying.');
      }
      sleep(2000);
    }
  }
  fs.rmSync(requestFile, { force: true });
  fs.rmSync(resultFile, { force: true });
  if (!result.ok) throw Error(result.error || result.output || 'The leader refused the request.');
  if (result.output) process.stdout.write(result.output.endsWith('\n') ? result.output : result.output + '\n');
}

try {
  const opts = parseArgs(process.argv.slice(2));
  if (fs.existsSync(path.join(ROOT, '.git'))) onLeader(opts);
  else askLeader(opts);
} catch (error) {
  console.error(`commit-via-leader: ${error.message}`);
  process.exit(1);
}
