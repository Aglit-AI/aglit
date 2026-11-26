#!/usr/bin/env node
'use strict';
// Advance the shared Dev baseline while retaining agent-written content.
// Unedited files take the incoming version; clean local merges are installed;
// overlapping edits and concurrent saves stay local, without waiting or parking.
// --merge <ref>, <commit>, --dry-run, --resolve and --resolve-local remain supported.
// --partial and --lease are accepted for older callers; ownership is advisory.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ZERO, createGit, repoRoot, changedEntries, diskState, mergeBlobs, writeIndexInfo, acquireLock,
  publishedBase, appliedChanges, recordAppliedPaths } = require('./git-shared-checkout.cjs');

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

/** Merge committed histories per hunk; only structural conflicts use a whole-file fallback. */
function mergeCommit(git, head, ref, branch, resolutions = {}, preference = 'ours') {
  if (!['ours', 'theirs'].includes(preference)) throw Error('Invalid merge preference');
  const other = git.text(['rev-parse', '--verify', `${ref}^{commit}`]);
  if (git.run(['merge-base', '--is-ancestor', other, head], { allowFail: true }).status === 0) return { target: head, conflicts: [], autoResolved: [] };
  if (git.run(['merge-base', '--is-ancestor', head, other], { allowFail: true }).status === 0) return { target: other, conflicts: [], autoResolved: [] };
  const mergeTree = options => {
    const result = git.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', ...options, head, other], { allowFail: true });
    const [tree, ...names] = String(result.stdout).trim().split('\n');
    if (![0, 1].includes(result.status) || !/^[a-f0-9]{40}$/.test(tree))
      throw Error(`git merge-tree failed: ${String(result.stderr).trim()}`);
    return { tree, conflicts: [...new Set(names.filter(Boolean))] };
  };
  const ordinary = mergeTree([]);
  // -X selects only overlapping hunks. Both sides' independent edits survive.
  const preferred = ordinary.conflicts.length ? mergeTree(['-X', preference]) : ordinary;
  let tree = preferred.tree;
  const autoResolved = ordinary.conflicts.filter(file => !Object.hasOwn(resolutions, file))
    .map(file => ({ path: file, reason: `kept ${preference === 'ours' ? 'current branch' : 'published'} conflicting hunks; retained independent edits` }));
  const remaining = new Set(preferred.conflicts);
  const selected = preference === 'ours' ? head : other;
  const blobAt = (commit, file) => {
    const line = git.text(['ls-tree', commit, '--', file]);
    return line ? { mode: line.split(/\s+/)[0], blob: line.split(/\s+/)[2] } : null;
  };
  const overrides = [...new Set([...remaining, ...ordinary.conflicts.filter(file => Object.hasOwn(resolutions, file))])];
  if (overrides.length) {
    const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-resolve-'));
    try {
      const scratch = createGit(git.cwd, { GIT_INDEX_FILE: path.join(indexDir, 'index') }, { hooks: false });
      scratch.run(['read-tree', tree]);
      for (const file of overrides) {
        if (Object.hasOwn(resolutions, file)) {
          const source = resolutions[file];
          if (source === null) { scratch.run(['update-index', '--force-remove', '--', file]); continue; }
          const blob = git.text(['hash-object', '-w', '--path', file, source]);
          const mode = entryMode(git, selected, file) ?? entryMode(git, preference === 'ours' ? other : head, file) ?? '100644';
          writeIndexInfo(scratch, [`${mode} ${blob}\t${file}`]);
          continue;
        }
        // ort already resolved text hunks. Remaining conflicts are structural.
        const entry = blobAt(selected, file);
        if (!entry) scratch.run(['update-index', '--force-remove', '--', file]);
        else writeIndexInfo(scratch, [`${entry.mode} ${entry.blob}\t${file}`]);
        const notice = autoResolved.find(item => item.path === file);
        if (notice) notice.reason = `kept ${preference === 'ours' ? 'current branch' : 'published'} entry for a structural conflict`;
      }
      tree = scratch.text(['write-tree']);
    } finally { fs.rmSync(indexDir, { recursive: true, force: true }); }
  }
  const message = `Merge ${ref} into ${branch.replace(/^refs\/heads\//, '')}`;
  return { target: git.text(['commit-tree', tree, '-p', head, '-p', other, '-m', message]), conflicts: [], autoResolved };
}

/** Keep notices across unrelated advances; retire a path when its committed content changes. */
function recordAutoResolved(git, gitDir, commit, entries, resolutions = {}) {
  const file = path.join(gitDir, 'aglit-auto-resolved.json');
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const entryAt = (revision, name) => git.text(['ls-tree', revision, '--', name]);
  const paths = new Map();
  for (const item of Array.isArray(previous?.paths) ? previous.paths : []) {
    if (typeof item?.path !== 'string' || typeof item?.reason !== 'string' || Object.hasOwn(resolutions, item.path)) continue;
    const recorded = item.entry ?? (/^[a-f0-9]{40}$/.test(previous.commit ?? '') ? entryAt(previous.commit, item.path) : null);
    if (recorded !== null && entryAt(commit, item.path) === recorded) paths.set(item.path, { ...item, entry: recorded });
  }
  for (const item of entries) paths.set(item.path, { ...item, entry: entryAt(commit, item.path), commit });
  if (!paths.size && !fs.existsSync(file)) return;
  const temp = file + '.' + process.pid;
  fs.writeFileSync(temp, JSON.stringify({ commit, paths: [...paths.values()] }));
  fs.renameSync(temp, file);
}

/** Plan (and unless dryRun, apply) an advance. Never throws for conflicts: they are returned. */
function advanceSharedCheckout({ root, merge = null, target: targetRef = null, dryRun = false, resolutions = {},
  localResolutions = {}, leaseId = null, hooks = true, label, partial = false, mergePreference = 'ours' } = {}) {
  const git = createGit(root, {}, { hooks });
  const gitDir = path.resolve(root, git.text(['rev-parse', '--git-dir']));
  const branch = git.text(['symbolic-ref', '-q', 'HEAD']);
  const release = dryRun ? () => {} : acquireLock(gitDir, 'aglit-advance.lock');
  try {
    // Path leases are advisory and do not serialize checkout advancement.
    const head = git.text(['rev-parse', 'HEAD']);
    const result = { branch, head, target: head, plan: [], conflicts: [], autoResolved: [], advanced: false, applied: [] };
    if (merge) {
      const merged = mergeCommit(git, head, merge, branch, resolutions, mergePreference);
      result.autoResolved.push(...merged.autoResolved);
      if (merged.conflicts.length) return { ...result, target: null, conflicts: merged.conflicts };
      result.target = merged.target;
    } else {
      result.target = git.text(['rev-parse', '--verify', `${targetRef}^{commit}`]);

    }
    if (result.target === head) {
      if (!dryRun) recordAutoResolved(git, gitDir, head, [], resolutions);
      return result;
    }

    const { plan } = result;
    for (const entry of appliedChanges(git, gitDir, head, result.target)) {
      const disk = diskState(git, root, entry.path);
      if (Object.hasOwn(localResolutions, entry.path) && localResolutions[entry.path] !== null && entry.newMode !== '120000') {
        plan.push({ ...entry, action: 'merge', disk, content: fs.readFileSync(localResolutions[entry.path]) });
        continue;
      }
      // Already hydrated: retain local edits without rewriting or re-merging.
      if (entry.oldBlob === entry.newBlob && entry.oldMode === entry.newMode) {
        plan.push({ ...entry, action: 'index', disk }); continue;
      }
      const atOld = entry.status === 'A' ? disk === null : disk?.blob === entry.oldBlob && disk.mode === entry.oldMode;
      const atNew = entry.status === 'D' ? disk === null : disk?.blob === entry.newBlob && disk.mode === entry.newMode;
      if (atNew) { plan.push({ ...entry, action: 'index', disk }); continue; }
      if (atOld) { plan.push({ ...entry, action: entry.status === 'D' ? 'delete' : 'write', disk }); continue; }
      // Local additions/deletions, relinks and mode changes are agent content.
      // Keep them on top of the new baseline rather than waiting or parking them.
      if (entry.status !== 'M' || !disk || disk.mode !== entry.oldMode || disk.mode !== entry.newMode || disk.mode === '120000' || entry.oldMode === '160000') {
        plan.push({ ...entry, action: 'index', disk }); continue;
      }
      // An agent that published this file and kept editing it grew the disk copy from
      // what it published, not from HEAD; merge from that (git-shared-checkout.cjs).
      const base = publishedBase(git, gitDir, entry.path, head, result.target) ?? entry.oldBlob;
      const merged = mergeBlobs(git, { base, oursFile: path.join(root, entry.path), theirs: entry.newBlob, label: entry.path });
      if (!merged.clean) { plan.push({ ...entry, action: 'index', disk }); continue; }
      plan.push({ ...entry, action: 'merge', disk, content: merged.content });
    }
    if (dryRun) return result;
    // A newer save wins without creating a waiting path. Its bytes remain local.
    const unchanged = item => {
      const now = diskState(git, root, item.path);
      return (now?.blob ?? null) === (item.disk?.blob ?? null) && (now?.mode ?? null) === (item.disk?.mode ?? null);
    };
    const safePlan = plan;
    const indexLines = [];
    for (const item of safePlan) {
      const full = path.join(root, item.path);
      // A save made since planning remains the authoritative local file.
      if (item.action !== 'index' && !unchanged(item)) item.action = 'index';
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
          } else {
            fs.renameSync(temp, full);
          }
        }
      }
      recordAppliedPaths(gitDir, [{ path: item.path, blob: item.newBlob, mode: item.newMode, commit: result.target }]);
      result.applied.push(item.path);
      indexLines.push(item.status === 'D' ? `0 ${ZERO}\t${item.path}` : `${item.newMode} ${item.newBlob}\t${item.path}`);
    }
    const unstagedLines = indexLines.filter(line => {
      const file = line.slice(line.indexOf('\t') + 1);
      const index = git.text(['ls-files', '--stage', '--', file]);
      const before = git.text(['ls-tree', head, '--', file]);
      if (!index || !before) return !index && !before;
      const i = index.split(/\s+/), b = before.split(/\s+/);
      return i[0] === b[0] && i[1] === b[2] && i[2] === '0';
    });
    writeIndexInfo(git, unstagedLines);
    git.run(['update-index', '-q', '--refresh'], { allowFail: true });
    git.run(['update-ref', '-m', `advance-shared-checkout: ${label ?? merge ?? targetRef}`, branch, result.target, head]);
    result.advanced = true;
    recordAutoResolved(git, gitDir, result.target, result.autoResolved, resolutions);
    return result;
  } finally {
    release();
  }
}

module.exports = { advanceSharedCheckout, mergeCommit };

if (require.main === module) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = advanceSharedCheckout({ ...opts, root: repoRoot() });
    for (const item of result.autoResolved) console.log(`  auto-resolved: ${item.path} (${item.reason})`);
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
