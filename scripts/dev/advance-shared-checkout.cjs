#!/usr/bin/env node
'use strict';
// Move the checked-out branch of a shared checkout forward together with its
// files, without touching anyone's uncommitted edits.
//
//   node scripts/dev/advance-shared-checkout.cjs <commit>            # target must contain HEAD
//   node scripts/dev/advance-shared-checkout.cjs --merge origin/master  # merge it in, then advance
//   --partial                      apply safe files even while other files wait
//   --dry-run                      print the plan only
//   --resolve <path>=<file>        committed content for a path that conflicts in the merge
//                                  (<file> "-" deletes it); never include others' uncommitted edits
//   --resolve-local <path>=<file>  final on-disk content for a path whose local edits conflict
//                                  with the incoming change; keep that owner's edits in it
//   --lease <id>                   act as the holder of a path lease (scripts/dev/path-lease.cjs)
//
// For every file the move changes:
//   on disk == old commit      -> replaced with the new content (it was nobody's edit)
//   on disk == new commit      -> left alone
//   on disk == a version the move publishes along the way
//                              -> replaced with the new content (a stale copy, not an edit)
//   on disk has local edits    -> three-way merged in place (old = base, disk = ours, new = theirs);
//                                 base is the version this checkout last published the file from
//                                 when that publication is newer than old (commit-owned-paths.cjs)
//                                 the edits stay uncommitted on top of the new content
//   merge conflict, a local file where the move adds/deletes one, or a path leased
//   by someone else            -> nothing is written, the branch does not move, and
//                                 the paths are listed for their owners
// With --merge, a path both sides changed resolves to the incoming version when the
// branch's own version of it already appears in the incoming history (the same change
// was committed here and published elsewhere); any other both-changed path still stops.
// The branch moves last, with a compare-and-swap on its old value.
// The desktop app uses advanceSharedCheckout() for the project page's Sync.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ZERO, createGit, repoRoot, changedEntries, diskState, mergeBlobs, writeIndexInfo, acquireLock,
  leaseConflicts, describeLease, publishedBase, appliedChanges, recordAppliedPaths } = require('./git-shared-checkout.cjs');

function parseArgs(argv) {
  const opts = { partial: false, dryRun: false, merge: null, target: null, leaseId: null, resolutions: {}, localResolutions: {} };
  const pair = (value, into) => {
    const split = String(value).indexOf('=');
    if (split < 1) throw Error(`Expected <path>=<file>, got ${value}`);
    const file = value.slice(split + 1);
    into[value.slice(0, split)] = file === '-' ? null : path.resolve(file);
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--partial') opts.partial = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--merge') opts.merge = argv[++i];
    else if (arg === '--lease') opts.leaseId = argv[++i];
    else if (arg === '--resolve') pair(argv[++i], opts.resolutions);
    else if (arg === '--resolve-local') pair(argv[++i], opts.localResolutions);
    else if (!arg.startsWith('-') && !opts.target) opts.target = arg;
    else throw Error(`Unknown argument: ${arg}`);
  }
  if (!opts.merge === !opts.target) throw Error('Pass exactly one of <commit> or --merge <ref>');
  return opts;
}

function entryMode(git, commit, file) {
  const line = git.text(['ls-tree', commit, '--', file]);
  return line ? line.split(/\s+/)[0] : null;
}

/**
 * Every version of `file` that a commit in from..to wrote. A local copy that is
 * identical in content and regular-file mode to one of them holds nothing
 * unpublished: it is a stale copy of
 * upstream work (for example a change committed on the shared checkout and also
 * published from elsewhere), so the newest upstream version can replace it.
 */
function publishedEntries(git, from, to, file) {
  const out = git.text(['log', '--raw', '--no-renames', '--no-abbrev', '--format=', `${from}..${to}`, '--', file]);
  const entries = new Set();
  for (const line of out.split('\n')) {
    const fields = line.startsWith(':') ? line.split('\t')[0].split(' ') : null;
    if (fields && ['100644', '100755'].includes(fields[1]) && fields[3] !== ZERO) {
      entries.add(`${fields[1]}:${fields[3]}`);
    }
  }
  return entries;
}

/** Merge `ref` into `head` without touching the checkout. Returns {target, conflicts, autoResolved}. */
function mergeCommit(git, head, ref, branch, resolutions = {}) {
  const other = git.text(['rev-parse', '--verify', `${ref}^{commit}`]);
  if (git.run(['merge-base', '--is-ancestor', other, head], { allowFail: true }).status === 0) return { target: head, conflicts: [], autoResolved: [] };
  if (git.run(['merge-base', '--is-ancestor', head, other], { allowFail: true }).status === 0) return { target: other, conflicts: [], autoResolved: [] };
  const result = git.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', head, other], { allowFail: true });
  const lines = String(result.stdout).trim().split('\n');
  let tree = lines[0];
  const autoResolved = [];
  if (result.status !== 0) {
    if (result.status !== 1 || !/^[a-f0-9]{40}$/.test(tree)) throw Error(`git merge-tree failed: ${String(result.stderr).trim()}`);
    const conflicted = [...new Set(lines.slice(1).filter(Boolean))];
    const base = git.text(['merge-base', head, other]);
    const blobAt = (commit, file) => {
      const line = git.text(['ls-tree', commit, '--', file]);
      return line ? { mode: line.split(/\s+/)[0], blob: line.split(/\s+/)[2] } : null;
    };
    const upstreamEntry = new Map();
    for (const file of conflicted) {
      if (Object.hasOwn(resolutions, file)) continue;
      const ours = blobAt(head, file);
      if (ours && ['100644', '100755'].includes(ours.mode) &&
          publishedEntries(git, base, other, file).has(`${ours.mode}:${ours.blob}`)) {
        upstreamEntry.set(file, blobAt(other, file));
        autoResolved.push({ path: file, reason: `${branch.replace(/^refs\/heads\//, '')}'s version was already published in ${ref}` });
      }
    }
    const unresolved = conflicted.filter(file => !Object.hasOwn(resolutions, file) && !upstreamEntry.has(file));
    if (unresolved.length) return { target: null, autoResolved, conflicts: unresolved.map(file => ({ path: file, reason: `${ref} and ${branch.replace(/^refs\/heads\//, '')} both changed it`, kind: 'merge' })) };
    const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-resolve-'));
    try {
      const scratch = createGit(git.cwd, { GIT_INDEX_FILE: path.join(indexDir, 'index') }, { hooks: false });
      scratch.run(['read-tree', tree]);
      for (const file of conflicted) {
        if (upstreamEntry.has(file)) {
          const entry = upstreamEntry.get(file);
          if (!entry) scratch.run(['update-index', '--force-remove', '--', file]);
          else writeIndexInfo(scratch, [`${entry.mode} ${entry.blob}\t${file}`]);
          continue;
        }
        const source = resolutions[file];
        if (source === null) { scratch.run(['update-index', '--force-remove', '--', file]); continue; }
        const blob = git.text(['hash-object', '-w', '--path', file, source]);
        const mode = entryMode(git, head, file) ?? entryMode(git, other, file) ?? '100644';
        writeIndexInfo(scratch, [`${mode} ${blob}\t${file}`]);
      }
      tree = scratch.text(['write-tree']);
    } finally { fs.rmSync(indexDir, { recursive: true, force: true }); }
  }
  const message = `Merge ${ref} into ${branch.replace(/^refs\/heads\//, '')}`;
  return { target: git.text(['commit-tree', tree, '-p', head, '-p', other, '-m', message]), conflicts: [], autoResolved };
}

/** Plan (and unless dryRun, apply) an advance. Never throws for conflicts: they are returned. */
function advanceSharedCheckout({ root, merge = null, target: targetRef = null, dryRun = false, resolutions = {},
  localResolutions = {}, leaseId = null, hooks = true, label, partial = false } = {}) {
  const git = createGit(root, {}, { hooks });
  const gitDir = path.resolve(root, git.text(['rev-parse', '--git-dir']));
  const branch = git.text(['symbolic-ref', '-q', 'HEAD']);
  const release = dryRun ? () => {} : acquireLock(gitDir, 'aglit-advance.lock');
  let releaseLeases = () => {};
  try {
    if (!dryRun) releaseLeases = acquireLock(gitDir, 'aglit-lease.lock');
    const head = git.text(['rev-parse', 'HEAD']);
    const result = { branch, head, target: head, plan: [], conflicts: [], autoResolved: [], advanced: false, applied: [] };
    if (merge) {
      const merged = mergeCommit(git, head, merge, branch, resolutions);
      result.autoResolved.push(...merged.autoResolved);
      if (merged.conflicts.length) return { ...result, target: null, conflicts: merged.conflicts };
      result.target = merged.target;
    } else {
      result.target = git.text(['rev-parse', '--verify', `${targetRef}^{commit}`]);
      if (result.target !== head && git.run(['merge-base', '--is-ancestor', head, result.target], { allowFail: true }).status !== 0) {
        throw Error(`${result.target.slice(0, 10)} does not contain HEAD ${head.slice(0, 10)}; moving there would drop commits. Use --merge.`);
      }
    }
    if (result.target === head) return result;

    const { plan, conflicts } = result;
    for (const entry of appliedChanges(git, gitDir, head, result.target)) {
      if (entry.historyConflict) {
        conflicts.push({ path: entry.path, kind: 'local', applied_commit: entry.appliedCommit,
          reason: 'incoming history differs from the applied published version; merge integration with the base first' });
        continue;
      }
      if (entry.oldMode === '160000' || entry.newMode === '160000') {
        conflicts.push({ path: entry.path, reason: 'submodule change; update it by hand', kind: 'local' });
        continue;
      }
      const disk = diskState(git, root, entry.path);
      // Already hydrated: retain local edits without rewriting or re-merging.
      if (entry.oldBlob === entry.newBlob && entry.oldMode === entry.newMode) {
        plan.push({ ...entry, action: 'index', disk }); continue;
      }
      const atOld = entry.status === 'A' ? disk === null : disk?.blob === entry.oldBlob && disk.mode === entry.oldMode;
      const atNew = entry.status === 'D' ? disk === null : disk?.blob === entry.newBlob && disk.mode === entry.newMode;
      if (atNew) { plan.push({ ...entry, action: 'index', disk }); continue; }
      if (atOld) { plan.push({ ...entry, action: entry.status === 'D' ? 'delete' : 'write', disk }); continue; }
      if (Object.hasOwn(localResolutions, entry.path) && localResolutions[entry.path] !== null && entry.newMode !== '120000') {
        plan.push({ ...entry, action: 'merge', disk, content: fs.readFileSync(localResolutions[entry.path]) });
        continue;
      }
      // The "edit" on disk is an exact copy of a version the move itself publishes:
      // nothing of anyone's is unpublished, so take the newest version.
      if (disk && ['100644', '100755'].includes(disk.mode) &&
          publishedEntries(git, head, result.target, entry.path).has(`${disk.mode}:${disk.blob}`)) {
        plan.push({ ...entry, action: entry.status === 'D' ? 'delete' : 'write', disk });
        result.autoResolved.push({ path: entry.path, reason: 'the file on disk was an already published version' });
        continue;
      }
      if (disk && disk.mode !== entry.oldMode && disk.mode !== entry.newMode) {
        conflicts.push({ path: entry.path, kind: 'local', reason: 'local file mode differs from both base and incoming modes' });
        continue;
      }
      if (entry.status !== 'M' || !disk || disk.mode === '120000' || entry.newMode === '120000') {
        conflicts.push({ path: entry.path, kind: 'local', reason: `local ${disk ? 'file' : 'deletion'} vs incoming ${entry.status === 'D' ? 'deletion' : entry.status === 'A' ? 'addition' : 'change'}` });
        continue;
      }
      // An agent that published this file and kept editing it grew the disk copy from
      // what it published, not from HEAD; merge from that (git-shared-checkout.cjs).
      const base = publishedBase(git, gitDir, entry.path, head, result.target) ?? entry.oldBlob;
      const merged = mergeBlobs(git, { base, oursFile: path.join(root, entry.path), theirs: entry.newBlob, label: entry.path });
      if (!merged.clean) { conflicts.push({ path: entry.path, kind: 'local', reason: 'local edits conflict with the incoming change' }); continue; }
      plan.push({ ...entry, action: 'merge', disk, content: merged.content });
    }
    const writes = plan.filter(item => item.action !== 'index').map(item => item.path);
    for (const lease of leaseConflicts(gitDir, [...writes, ...conflicts.map(item => item.path)], leaseId)) {
      for (const file of lease.paths.filter(file => writes.includes(file) || conflicts.some(item => item.path === file))) {
        conflicts.push({ path: file, kind: 'lease', owner: lease.owner, reason: describeLease(lease, [file]) });
      }
    }
    const blocked = new Set(conflicts.map(item => item.path));
    if (dryRun || (conflicts.length && !partial)) return result;
    const safePlan = plan.filter(item => !blocked.has(item.path));

    // Nothing written yet. Re-check every path before writing so an edit that
    // landed while we planned is never overwritten.
    const unchanged = item => {
      const now = diskState(git, root, item.path);
      return (now?.blob ?? null) === (item.disk?.blob ?? null) && (now?.mode ?? null) === (item.disk?.mode ?? null);
    };
    for (const item of safePlan) {
      if (!unchanged(item)) {
        if (!partial) throw Error(`${item.path} changed while planning; nothing was written. Run again.`);
        blocked.add(item.path);
        conflicts.push({ path: item.path, kind: 'local', reason: 'saved during advance; retry next publication' });
      }
    }
    const indexLines = [];
    let written = 0;
    for (const item of safePlan) {
      if (blocked.has(item.path)) continue;
      const full = path.join(root, item.path);
      // Agents keep saving while earlier files are written, so check each file again
      // right before replacing it. Files already written hold exactly their planned
      // content (the target version, or a clean merge of it), so stopping here is
      // safe: the branch and index stay put and the next advance picks them up.
      if (item.action !== 'index' && !unchanged(item)) {
        if (partial) { conflicts.push({ path: item.path, kind: 'local', reason: 'saved during advance; retry next publication' }); continue; }
        throw Error(`${item.path} changed while advancing; ${written} file(s) already hold the new version and the branch did not move. Run again.`);
      }
      if (item.action !== 'index') written++;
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
          // Last look with the new content ready, so the window is one rename wide.
          if (!unchanged(item)) {
            fs.rmSync(temp, { force: true });
            if (partial) { conflicts.push({ path: item.path, kind: 'local', reason: 'saved during advance; retry next publication' }); continue; }
            throw Error(`${item.path} changed while advancing; ${written - 1} file(s) already hold the new version and the branch did not move. Run again.`);
          }
          fs.renameSync(temp, full);
        }
      }
      recordAppliedPaths(gitDir, [{ path: item.path, blob: item.newBlob, mode: item.newMode, commit: result.target }]);
      result.applied.push(item.path);
      indexLines.push(item.status === 'D' ? `0 ${ZERO}\t${item.path}` : `${item.newMode} ${item.newBlob}\t${item.path}`);
    }
    if (conflicts.length) return result;
    writeIndexInfo(git, indexLines);
    git.run(['update-index', '-q', '--refresh'], { allowFail: true });
    git.run(['update-ref', '-m', `advance-shared-checkout: ${label ?? merge ?? targetRef}`, branch, result.target, head]);
    result.advanced = true;
    return result;
  } finally {
    releaseLeases();
    release();
  }
}

module.exports = { advanceSharedCheckout, mergeCommit };

if (require.main === module) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = advanceSharedCheckout({ ...opts, root: repoRoot() });
    for (const item of result.autoResolved) console.log(`  took the published version: ${item.path} (${item.reason})`);
    if (result.conflicts.length) {
      console.error(`Not advancing ${result.branch}; ${result.conflicts.length} path(s) need their owner first:\n  ${result.conflicts.map(item => `${item.path} (${item.reason})`).join('\n  ')}`);
      if (result.conflicts.some(item => item.kind === 'merge')) console.error('Resolve them with --resolve <path>=<file> (committed content), under a path lease.');
      process.exitCode = 2;
    } else if (result.target === result.head) {
      console.log(`${result.branch} is already at ${result.head.slice(0, 10)}`);
    } else {
      const counts = result.plan.reduce((acc, item) => ({ ...acc, [item.action]: (acc[item.action] ?? 0) + 1 }), {});
      console.log(`${result.branch}: ${result.head.slice(0, 10)} -> ${result.target.slice(0, 10)} ${JSON.stringify(counts)}`);
      for (const item of result.plan.filter(p => p.action === 'merge')) console.log(`  merged local edits: ${item.path}`);
      if (result.advanced) console.log(`Advanced ${result.branch} to ${result.target.slice(0, 10)}.`);
    }
  } catch (error) {
    console.error(`advance-shared-checkout: ${error.message}`);
    process.exit(1);
  }
}
