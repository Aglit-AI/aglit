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
const { ZERO, createGit, repoRoot, diskState, mergeBlobs, writeIndexInfo, leaseConflicts, describeLease } = require('./git-shared-checkout.cjs');
const { checkGuide, template } = require('./commit-guide.cjs');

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

function buildCandidate(git, root, opts, tip, base) {
  const entries = [];
  const conflicts = [];
  for (const file of opts.paths) {
    const disk = diskState(git, root, file);
    if (disk?.mode === 'other') { conflicts.push(`${file} (not a regular file)`); continue; }
    const mine = disk?.blob ?? null;
    const baseBlob = blobAt(git, base, file);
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
  return { entries, conflicts };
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
  try {
    for (let attempt = 1; attempt <= 5; attempt++) {
      git.run(['fetch', '-q', opts.remote, `+refs/heads/${opts.branch}:${remoteRef}`]);
      const tip = git.text(['rev-parse', remoteRef]);
      const { entries, conflicts } = buildCandidate(git, root, opts, tip, base);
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
        console.log(`Pushed ${commit} to ${opts.remote}/${opts.branch}.`);
        console.log('The shared checkout is not moved; its integration owner advances it with advance-shared-checkout.cjs.');
        return;
      }
      console.log(`  push rejected (attempt ${attempt}): ${String(push.stderr).trim().split('\n').pop()}; rebuilding on the new tip`);
    }
    throw Error(`${opts.branch} kept moving; try again shortly`);
  } finally {
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
}

try { main(); } catch (error) {
  console.error(`commit-owned-paths: ${error.message}`);
  process.exit(1);
}
