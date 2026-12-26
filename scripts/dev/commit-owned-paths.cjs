#!/usr/bin/env node
'use strict';
// Commit exactly the paths you own from a shared checkout onto the current tip
// of a remote branch, without touching the checkout's branch, index or files.
//
//   node scripts/dev/commit-owned-paths.cjs --branch dev-swarm -F message.txt -- path/a.ts path/b.ts
//   options: --remote origin  --base <commit> (accepted for compatibility; unused)  -m <message>  --dry-run
//            --content <path>=<source-file> (publish selected content; preserve the working file)
//            --no-guide (merges/reconciliation only; see commit-guide.cjs)
//            --lease <id> (advisory ownership only)
//
// The message must carry a review guide (`Guide: key | Title`, overview,
// `* path` summaries) for the project Review tab; scripts/dev/commit-guide.cjs.
//
// Selected disk content is authoritative: last writer wins on each selected path.
// A prior read-time base and advisory path ownership never block publication.
// The push is a plain fast-forward push, which is the compare-and-swap: if the
// branch moved, fetch, rebuild on the new tip and retry. Never force.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ZERO, createGit, repoRoot, diskState, writeIndexInfo,
  recordPublications, waitForLock } = require('./git-shared-checkout.cjs');
const { checkGuide, commitTaskId, template } = require('./commit-guide.cjs');
const { withSessionTrailers } = require('./session-trailer.cjs');

function parseArgs(argv) {
  const opts = { remote: 'origin', branch: null, base: null, content: {}, message: null, taskId: undefined, dryRun: false, guide: true, leaseId: null, paths: [] };
  let i = 0;
  for (; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { i++; break; }
    if (arg === '--remote') opts.remote = argv[++i];
    else if (arg === '--branch') opts.branch = argv[++i];
    else if (arg === '--base') opts.base = argv[++i];
    else if (arg === '--content') {
      const value = argv[++i] ?? '';
      const split = value.indexOf('=');
      if (split < 1 || split === value.length - 1) throw Error('--content needs <path>=<source-file>');
      opts.content[value.slice(0, split)] = path.resolve(value.slice(split + 1));
    }
    else if (arg === '--task-id') opts.taskId = commitTaskId('', argv[++i] ?? '');
    else if (arg === '-m') opts.message = argv[++i];
    else if (arg === '-F') opts.message = fs.readFileSync(argv[++i], 'utf8');
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-guide') opts.guide = false;
    else if (arg === '--lease') opts.leaseId = argv[++i];
    else throw Error(`Unknown argument: ${arg}`);
  }
  opts.paths = argv.slice(i);
  if (!opts.branch || !/^[A-Za-z0-9._/-]+$/.test(opts.branch)) throw Error('--branch <name> is required');
  for (const file of Object.keys(opts.content)) if (!opts.paths.includes(file)) throw Error(`--content path is not selected: ${file}`);
  if (!opts.message?.trim()) throw Error('A commit message (-m or -F) is required');
  if (!opts.paths.length) throw Error('List the owned paths after --');
  // commit-tree runs no hooks: link the commit to this chat here (Chat-Session-Id etc.).
  opts.message = withSessionTrailers(opts.message, { ...process.env, AGLIT_TASK_ID: opts.taskId ?? process.env.AGLIT_TASK_ID });
  if (opts.guide) {
    const { problems, warnings } = checkGuide(opts.message, opts.paths);
    for (const warning of warnings) console.log(`  guide: ${warning}`);
    if (problems.length) throw Error(`The message needs a review guide for the project Review tab:\n  ${problems.join('\n  ')}\n\nAdd this after the subject's blank line and fill it in:\n\n${template(opts.paths)}\n`);
  }
  return opts;
}

function blobAt(git, commit, file) {
  const result = git.run(['rev-parse', '-q', '--verify', `${commit}:${file}`], { allowFail: true });
  return result.status === 0 ? String(result.stdout).trim() : null;
}

function modeAt(git, commit, file) {
  const line = git.text(['ls-tree', commit, '--', file]);
  return line ? line.split(/\s+/)[0] : null;
}

function buildCandidate(git, root, opts, tip, base, gitDir) {
  const entries = [];
  const conflicts = [];
  const published = [];
  for (const file of opts.paths) {
    const source = opts.content[file] ?? path.join(root, file);
    const disk = opts.content[file] ? diskState(git, path.dirname(source), path.basename(source)) : diskState(git, root, file);
    if (opts.content[file] && !disk) throw Error(`Selected content source does not exist: ${file}`);
    // A --content source is usually a temporary copy without the executable bit.
    // Keep the path's own mode (working tree, else tip) so publishing it does not
    // drop +x from files such as packages/cli/bin/aglit.cjs.
    if (opts.content[file] && (disk.mode === '100644' || disk.mode === '100755')) {
      const own = diskState(git, root, file)?.mode ?? modeAt(git, tip, file);
      if (own === '100644' || own === '100755') disk.mode = own;
    }
    if (disk?.mode === 'other') { conflicts.push(`${file} (not a regular file)`); continue; }
    const mine = disk?.blob ?? null;
    const tipBlob = blobAt(git, tip, file);
    if (mine === tipBlob && (!disk || disk.mode === modeAt(git, tip, file))) continue;
    if (!disk) { entries.push(`0 ${ZERO}\t${file}`); continue; }
    const blob = disk.mode === '120000'
      ? git.text(['hash-object', '-w', '--stdin'], { input: fs.readlinkSync(source) })
      : git.text(['hash-object', '-w', '--path', file, source]);
    entries.push(`${disk.mode} ${blob}\t${file}`);
    if (!opts.content[file] && disk.mode !== '120000') published.push({ path: file, mine: blob });
  }
  return { entries, conflicts, published };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = repoRoot();
  const git = createGit(root);
  const base = null; // --base is retained only for older callers.
  const gitDir = path.resolve(root, git.text(['rev-parse', '--git-dir']));
  // Path ownership is advisory; another chat may publish the same file.
  const remoteRef = `refs/remotes/${opts.remote}/${opts.branch}`;
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-owned-commit-'));
  const scratch = createGit(root, { GIT_INDEX_FILE: path.join(indexDir, 'index') });
  // Agents publishing from one checkout queue here instead of racing each other's
  // pushes; other computers still meet at the push compare-and-swap below.
  const unlockPublish = opts.dryRun ? () => {} : waitForLock(gitDir, 'aglit-publish.lock', 180_000);
  let publishLocked = true;
  const releasePublish = () => { if (publishLocked) { publishLocked = false; unlockPublish(); } };
  try {
    const attempts = 12;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const fetched = git.run(['fetch', '-q', opts.remote, `+refs/heads/${opts.branch}:${remoteRef}`], { allowFail: true });
      if (fetched.status !== 0) {
        const reason = String(fetched.stderr).trim();
        // Another agent's fetch updated the same remote-tracking ref at that moment.
        if (!/cannot lock ref|unable to update local ref|\.lock': File exists/.test(reason) || attempt === attempts) throw Error(`git fetch failed: ${reason}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 + Math.round(Math.random() * 200));
        continue;
      }
      const tip = git.text(['rev-parse', remoteRef]);
      const { entries, conflicts, published } = buildCandidate(git, root, opts, tip, base, gitDir);
      if (conflicts.length) throw Error(`Not committing:\n  ${conflicts.join('\n  ')}`);
      if (!entries.length) { console.log(`Nothing to commit: ${opts.branch} already has these paths.`); return; }
      scratch.run(['read-tree', tip]);
      writeIndexInfo(scratch, entries);
      const tree = scratch.text(['write-tree']);
      require('./scan-git-content.cjs').scanTree(root, tip, tree, opts.message);
      const commit = git.text(['commit-tree', tree, '-p', tip], { input: opts.message });
      const files = git.text(['diff-tree', '--no-commit-id', '--name-status', '-r', tip, commit]);
      console.log(`Candidate ${commit.slice(0, 10)} on ${tip.slice(0, 10)}:\n${files}`);
      if (opts.dryRun) return;
      const push = git.run(['push', '-q', opts.remote, `${commit}:refs/heads/${opts.branch}`], { allowFail: true });
      if (push.status === 0) {
        git.run(['update-ref', remoteRef, commit, tip], { allowFail: true });
        recordPublications(gitDir, published.map(entry => ({ ...entry, commit })));
        console.log(`Pushed ${commit} to ${opts.remote}/${opts.branch}.`);
        // The publication is durable. Checkout planning must never occupy the
        // publish queue, even if another chat is resolving many waiting paths.
        releasePublish();
        require('./advance-published-paths.cjs').advancePublishedPaths({ root, commit, branch: opts.branch, leaseId: opts.leaseId });
        return;
      }
      const pushError = String(push.stderr).trim();
      // Only a moved remote tip is a race worth retrying. Anything else (hooks,
      // protection, auth, rejected content) must surface its full reason now.
      const remoteTip = git.run(['ls-remote', opts.remote, `refs/heads/${opts.branch}`], { allowFail: true });
      const currentTip = String(remoteTip.stdout || '').trim().split(/\s+/)[0];
      if (remoteTip.status === 0 && currentTip === tip) {
        throw Error(`push to ${opts.remote}/${opts.branch} rejected while the tip was unchanged (${tip.slice(0, 10)}), so it is not a race:\n${pushError}`);
      }
      console.log(`  push rejected (attempt ${attempt}): ${pushError.split('\n').filter(Boolean).slice(-3).join(' | ')}; rebuilding on the new tip`);
      // Many agents publish to one branch at once; spread the retries out.
      if (attempt < attempts) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.round(Math.random() * 250 * Math.min(attempt, 6)));
    }
    throw Error(`${opts.branch} kept moving; try again shortly`);
  } finally {
    releasePublish();
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
}

try { main(); } catch (error) {
  console.error(`commit-owned-paths: ${error.message}`);
  process.exit(1);
}
