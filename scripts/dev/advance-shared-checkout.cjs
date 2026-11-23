#!/usr/bin/env node
'use strict';
// Move the checked-out branch of a shared checkout forward together with its
// files, without touching anyone's uncommitted edits.
//
//   node scripts/dev/advance-shared-checkout.cjs <commit>            # target must contain HEAD
//   node scripts/dev/advance-shared-checkout.cjs --merge origin/master  # merge it in, then advance
//   add --dry-run to print the plan only
//
// For every file the move changes:
//   on disk == old commit      -> replaced with the new content (it was nobody's edit)
//   on disk == new commit      -> left alone
//   on disk has local edits    -> three-way merged in place (old = base, disk = ours, new = theirs);
//                                 the edits stay uncommitted on top of the new content
//   merge conflict, or a local file where the move adds/deletes one -> nothing is written,
//                                 the branch does not move, and the paths are listed for their owners
// The branch moves last, with a compare-and-swap on its old value.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const fs = require('node:fs');
const path = require('node:path');
const { ZERO, createGit, repoRoot, changedEntries, diskState, mergeBlobs, writeIndexInfo, acquireLock } =
  require('./git-shared-checkout.cjs');

function parseArgs(argv) {
  const opts = { dryRun: false, merge: null, target: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--merge') opts.merge = argv[++i];
    else if (!arg.startsWith('-') && !opts.target) opts.target = arg;
    else throw Error(`Unknown argument: ${arg}`);
  }
  if (!opts.merge === !opts.target) throw Error('Pass exactly one of <commit> or --merge <ref>');
  return opts;
}

function mergeCommit(git, head, ref, branch) {
  const other = git.text(['rev-parse', '--verify', `${ref}^{commit}`]);
  if (git.run(['merge-base', '--is-ancestor', other, head], { allowFail: true }).status === 0) return head;
  if (git.run(['merge-base', '--is-ancestor', head, other], { allowFail: true }).status === 0) return other;
  const result = git.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', head, other], { allowFail: true });
  const lines = String(result.stdout).trim().split('\n');
  if (result.status !== 0) {
    throw Error(`${ref} does not merge cleanly into ${branch}; conflicting paths:\n  ${lines.slice(1).join('\n  ')}`);
  }
  const message = `Merge ${ref} into ${branch.replace(/^refs\/heads\//, '')}`;
  return git.text(['commit-tree', lines[0], '-p', head, '-p', other, '-m', message]);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = repoRoot();
  const git = createGit(root);
  const gitDir = path.resolve(root, git.text(['rev-parse', '--git-dir']));
  const branch = git.text(['symbolic-ref', '-q', 'HEAD']);
  const release = opts.dryRun ? () => {} : acquireLock(gitDir, 'aglit-advance.lock');
  try {
    const head = git.text(['rev-parse', 'HEAD']);
    const target = opts.merge
      ? mergeCommit(git, head, opts.merge, branch)
      : git.text(['rev-parse', '--verify', `${opts.target}^{commit}`]);
    if (target === head) { console.log(`${branch} is already at ${head.slice(0, 10)}`); return; }
    if (git.run(['merge-base', '--is-ancestor', head, target], { allowFail: true }).status !== 0) {
      throw Error(`${target.slice(0, 10)} does not contain HEAD ${head.slice(0, 10)}; moving there would drop commits. Use --merge.`);
    }

    const plan = [];
    const conflicts = [];
    for (const entry of changedEntries(git, head, target)) {
      if (entry.oldMode === '160000' || entry.newMode === '160000') {
        conflicts.push(`${entry.path} (submodule change; update it by hand)`);
        continue;
      }
      const disk = diskState(git, root, entry.path);
      const atOld = entry.status === 'A' ? disk === null : disk?.blob === entry.oldBlob;
      const atNew = entry.status === 'D' ? disk === null : disk?.blob === entry.newBlob && disk.mode === entry.newMode;
      if (atNew) { plan.push({ ...entry, action: 'index', disk }); continue; }
      if (atOld) { plan.push({ ...entry, action: entry.status === 'D' ? 'delete' : 'write', disk }); continue; }
      if (entry.status !== 'M' || !disk || disk.mode === '120000' || entry.newMode === '120000') {
        conflicts.push(`${entry.path} (local ${disk ? 'file' : 'deletion'} vs incoming ${entry.status === 'D' ? 'deletion' : entry.status === 'A' ? 'addition' : 'change'})`);
        continue;
      }
      const merged = mergeBlobs(git, {
        base: entry.oldBlob, oursFile: path.join(root, entry.path), theirs: entry.newBlob, label: entry.path,
      });
      if (!merged.clean) { conflicts.push(`${entry.path} (local edits conflict with the incoming change)`); continue; }
      plan.push({ ...entry, action: 'merge', disk, content: merged.content });
    }

    const counts = plan.reduce((acc, item) => ({ ...acc, [item.action]: (acc[item.action] ?? 0) + 1 }), {});
    console.log(`${branch}: ${head.slice(0, 10)} -> ${target.slice(0, 10)} ${JSON.stringify(counts)}`);
    for (const item of plan.filter(p => p.action === 'merge')) console.log(`  merged local edits: ${item.path}`);
    if (conflicts.length) {
      console.error(`Not advancing; ${conflicts.length} path(s) need their owner first:\n  ${conflicts.join('\n  ')}`);
      process.exitCode = 2;
      return;
    }
    if (opts.dryRun) return;

    // Nothing written yet. Re-check every path right before writing so an edit
    // that landed while we planned is never overwritten.
    for (const item of plan) {
      const now = diskState(git, root, item.path);
      if ((now?.blob ?? null) !== (item.disk?.blob ?? null)) {
        throw Error(`${item.path} changed while planning; nothing was written. Run again.`);
      }
    }
    const indexLines = [];
    for (const item of plan) {
      const full = path.join(root, item.path);
      if (item.action === 'delete') {
        fs.rmSync(full, { force: true });
      } else if (item.action === 'write' || item.action === 'merge') {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        const temp = `${full}.aglit-advance-${process.pid}`;
        if (item.newMode === '120000') {
          fs.rmSync(full, { force: true });
          fs.symlinkSync(String(git.run(['cat-file', 'blob', item.newBlob])), full);
        } else {
          const content = item.action === 'merge' ? item.content : git.run(['cat-file', 'blob', item.newBlob], { raw: true });
          fs.writeFileSync(temp, content, { mode: item.newMode === '100755' ? 0o755 : 0o644 });
          fs.chmodSync(temp, item.newMode === '100755' ? 0o755 : 0o644);
          fs.renameSync(temp, full);
        }
      }
      indexLines.push(item.status === 'D' ? `0 ${ZERO}\t${item.path}` : `${item.newMode} ${item.newBlob}\t${item.path}`);
    }
    writeIndexInfo(git, indexLines);
    git.run(['update-index', '-q', '--refresh'], { allowFail: true });
    git.run(['update-ref', '-m', `advance-shared-checkout: ${opts.merge ?? opts.target}`, branch, target, head]);
    console.log(`Advanced ${branch} to ${target.slice(0, 10)}.`);
  } finally {
    release();
  }
}

try { main(); } catch (error) {
  console.error(`advance-shared-checkout: ${error.message}`);
  process.exit(1);
}
