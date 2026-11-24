#!/usr/bin/env node
'use strict';
// Commit exactly the paths you own from a shared checkout onto the current tip
// of a remote branch, without touching the checkout's branch, index or files.
//
//   node scripts/dev/commit-owned-paths.cjs --branch dev-swarm -F message.txt -- path/a.ts path/b.ts
//   options: --remote origin  --base <commit> (default HEAD)  -m <message>  --dry-run
//            --no-guide (merges/reconciliation only; see commit-guide.cjs)
//            --lease <id> (commit paths you hold a path lease on; others are refused)
//
// The message must carry a review guide (`Guide: key | Title`, overview,
// `* path` summaries) for the project Review tab; scripts/dev/commit-guide.cjs.
//
// For each path, `base` is what your edit started from (the checkout's HEAD by
// default), `mine` is the file on disk (absent = deletion) and `tip` is the
// remote branch:
//   tip == base   -> take mine
//   tip == mine   -> nothing to do for this path
//   otherwise     -> three-way merge (base, mine, tip); a conflict stops the commit
// The push is a plain fast-forward push, which is the compare-and-swap: if the
// branch moved, fetch, rebuild on the new tip and retry. Never force.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ZERO, createGit, repoRoot, diskState, mergeBlobs, writeIndexInfo, leaseConflicts, describeLease,
  recordPublications, publishedBase, waitForLock } = require('./git-shared-checkout.cjs');
const { checkGuide, template } = require('./commit-guide.cjs');
const { withSessionTrailers } = require('./session-trailer.cjs');

function parseArgs(argv) {
  const opts = { remote: 'origin', branch: null, base: 'HEAD', message: null, dryRun: false, guide: true, leaseId: null, paths: [] };
  let i = 0;
  for (; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { i++; break; }
    if (arg === '--remote') opts.remote = argv[++i];
    else if (arg === '--branch') opts.branch = argv[++i];
    else if (arg === '--base') opts.base = argv[++i];
    else if (arg === '-m') opts.message = argv[++i];
    else if (arg === '-F') opts.message = fs.readFileSync(argv[++i], 'utf8');
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-guide') opts.guide = false;
    else if (arg === '--lease') opts.leaseId = argv[++i];
    else throw Error(`Unknown argument: ${arg}`);
  }
  opts.paths = argv.slice(i);
  if (!opts.branch || !/^[A-Za-z0-9._/-]+$/.test(opts.branch)) throw Error('--branch <name> is required');
  if (!opts.message?.trim()) throw Error('A commit message (-m or -F) is required');
  if (!opts.paths.length) throw Error('List the owned paths after --');
  // commit-tree runs no hooks: link the commit to this chat here (Chat-Session-Id etc.).
  try { opts.message = withSessionTrailers(opts.message); } catch (error) { console.log(`  session trailer skipped: ${error.message}`); }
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
    const disk = diskState(git, root, file);
    if (disk?.mode === 'other') { conflicts.push(`${file} (not a regular file)`); continue; }
    const mine = disk?.blob ?? null;
    // An earlier publication of this path from this checkout that HEAD does not have
    // yet is what the edit on disk grew from (git-shared-checkout.cjs publishedBase).
    const baseBlob = publishedBase(git, gitDir, file, base, tip) ?? blobAt(git, base, file);
    if (disk && disk.mode !== '120000') published.push({ path: file, mine: git.text(['hash-object', '-w', '--path', file, path.join(root, file)]) });
    const tipBlob = blobAt(git, tip, file);
    if (mine === tipBlob && (!disk || disk.mode === modeAt(git, tip, file))) continue;
    if (mine === baseBlob && tipBlob !== baseBlob) {
      console.log(`  skip ${file}: unchanged from base; the tip's newer version is kept`);
      continue;
    }
    if (tipBlob === baseBlob) {
      if (!disk) { entries.push(`0 ${ZERO}\t${file}`); continue; }
      const blob = disk.mode === '120000'
        ? git.text(['hash-object', '-w', '--stdin'], { input: fs.readlinkSync(path.join(root, file)) })
        : git.text(['hash-object', '-w', '--path', file, path.join(root, file)]);
      entries.push(`${disk.mode} ${blob}\t${file}`);
      continue;
    }
    if (!disk || !tipBlob || !baseBlob || disk.mode === '120000') {
      conflicts.push(`${file} (changed on ${opts.branch} since your base, and one side added, deleted or relinked it)`);
      continue;
    }
    const merged = mergeBlobs(git, { base: baseBlob, oursFile: path.join(root, file), theirs: tipBlob, label: file });
    if (!merged.clean) { conflicts.push(`${file} (your edit conflicts with ${opts.branch}; merge by hand)`); continue; }
    const blob = git.text(['hash-object', '-w', '--stdin', '--path', file], { input: merged.content });
    entries.push(`${disk.mode} ${blob}\t${file}`);
    console.log(`  merged ${file} with newer ${opts.branch} changes`);
  }
  return { entries, conflicts, published };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = repoRoot();
  const git = createGit(root);
  const base = git.text(['rev-parse', '--verify', `${opts.base}^{commit}`]);
  const gitDir = path.resolve(root, git.text(['rev-parse', '--git-dir']));
  const leased = leaseConflicts(gitDir, opts.paths, opts.leaseId);
  if (leased.length) throw Error(leased.map(lease => describeLease(lease, opts.paths)).join('\n'));
  const remoteRef = `refs/remotes/${opts.remote}/${opts.branch}`;
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-owned-commit-'));
  const scratch = createGit(root, { GIT_INDEX_FILE: path.join(indexDir, 'index') });
  // Agents publishing from one checkout queue here instead of racing each other's
  // pushes; other computers still meet at the push compare-and-swap below.
  const releasePublish = opts.dryRun ? () => {} : waitForLock(gitDir, 'aglit-publish.lock', 180_000);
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
      // Commits on the checkout that the branch never got (someone committed on the
      // shared checkout) are part of the edit, not of the base: merge from where the
      // checkout and the branch last agreed.
      const ancestor = opts.base === 'HEAD' && git.run(['merge-base', '--is-ancestor', base, tip], { allowFail: true }).status !== 0
        ? git.run(['merge-base', base, tip], { allowFail: true }) : null;
      const from = ancestor?.status === 0 ? String(ancestor.stdout).trim() : base;
      const { entries, conflicts, published } = buildCandidate(git, root, opts, tip, from, gitDir);
      if (conflicts.length) throw Error(`Not committing:\n  ${conflicts.join('\n  ')}`);
      if (!entries.length) { console.log(`Nothing to commit: ${opts.branch} already has these paths.`); return; }
      scratch.run(['read-tree', tip]);
      writeIndexInfo(scratch, entries);
      const tree = scratch.text(['write-tree']);
      const commit = git.text(['commit-tree', tree, '-p', tip], { input: opts.message });
      const files = git.text(['diff-tree', '--no-commit-id', '--name-status', '-r', tip, commit]);
      console.log(`Candidate ${commit.slice(0, 10)} on ${tip.slice(0, 10)}:\n${files}`);
      if (opts.dryRun) return;
      const push = git.run(['push', '-q', opts.remote, `${commit}:refs/heads/${opts.branch}`], { allowFail: true });
      if (push.status === 0) {
        git.run(['update-ref', remoteRef, commit, tip], { allowFail: true });
        recordPublications(gitDir, published.map(entry => ({ ...entry, commit })));
        console.log(`Pushed ${commit} to ${opts.remote}/${opts.branch}.`);
        console.log('The shared checkout is not moved; its integration owner advances it with advance-shared-checkout.cjs.');
        return;
      }
      console.log(`  push rejected (attempt ${attempt}): ${String(push.stderr).trim().split('\n').pop()}; rebuilding on the new tip`);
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
