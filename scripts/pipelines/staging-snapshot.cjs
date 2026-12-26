#!/usr/bin/env node
'use strict';
// Snapshot this checkout's local changes onto the current origin/master as a
// Staging-only release commit, pushed to release/staging-<commit>. Nobody's
// working files, index or branches change: the commit is built in a temporary
// index and pushed by its hash.
//
//   node scripts/pipelines/staging-snapshot.cjs [--include-untracked PATH ...] [--dry-run]
//
// Then build and publish it to Staging ahead of the queue:
//   ssh aglit@mike.<tailnet>.ts.net 'node - --source <commit>' < scripts/pipelines/urgent-staging-release.cjs
//
// Which files go in: tracked files whose working copy differs from both HEAD
// and origin/master (real local edits, including deletions). A file that only
// differs because this checkout's HEAD lags master keeps master's version.
// Untracked files go in only when named with --include-untracked. Secret-looking
// files (.env, keys, credentials) are always refused.
//
// Pipelines admit the commit only from that exact ref, only up to a Staging
// stage; every Production stage refuses it (device-pipeline-service.cjs,
// device-pipeline-external.cjs).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawnSync } = require('node:child_process');

const GIT = fs.existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git';
// Reads never refresh the shared checkout's index.
process.env.GIT_OPTIONAL_LOCKS = '0';
const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const untracked = argv.flatMap((arg, index) => arg === '--include-untracked' && argv[index + 1] ? [argv[index + 1]] : []);
const SECRET = /(?:^|\/)(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|keychain)|.*credentials.*|id_(?:rsa|ed25519).*)$/i;

function git(args, { env, input, allowFail = false } = {}) {
  const result = spawnSync(GIT, args, { encoding: 'utf8', maxBuffer: 256 << 20, input, env: { ...process.env, ...env } });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (allowFail) return null;
    throw Error(`git ${args[0]} failed: ${String(result.stderr).trim().split('\n').slice(-2).join(' ')}`);
  }
  return result.stdout;
}

function main() {
  const root = git(['rev-parse', '--show-toplevel']).trim();
  process.chdir(root);
  git(['fetch', '-q', 'origin', '+refs/heads/master:refs/remotes/origin/master']);
  const base = git(['rev-parse', 'refs/remotes/origin/master^{commit}']).trim();
  const blobAt = (commit, file) => git(['rev-parse', '-q', '--verify', `${commit}:${file}`], { allowFail: true })?.trim() || null;
  const changed = git(['diff', '--name-only', '-z', '--no-renames', 'HEAD']).split('\0').filter(Boolean);
  for (const file of untracked) {
    const relative = path.relative(root, path.resolve(file)).split(path.sep).join('/');
    if (relative.startsWith('..') || !fs.existsSync(relative)) throw Error(`--include-untracked ${file}: not a file in this checkout`);
    if (git(['ls-files', '--error-unmatch', '--', relative], { allowFail: true }) !== null) throw Error(`--include-untracked ${file}: already tracked`);
    changed.push(relative);
  }
  // Blob ids this path has had in recent commits on any branch.
  const committedVersions = file => new Set(git(['log', '--all', '--format=', '--raw', '--no-abbrev', '--no-renames', '-n', '400', '--', file])
    .split('\n').map(line => line.split(/\s+/)[3]).filter(id => /^[0-9a-f]{40}$/.test(id || '')));
  const entries = [], stale = [], behind = [];
  for (const file of [...new Set(changed)]) {
    if (SECRET.test(file)) throw Error(`${file} looks like a secret; it is never included in a snapshot`);
    const master = blobAt(base, file);
    if (!fs.existsSync(file)) {
      if (master) entries.push({ file, change: 'deleted' });
      continue;
    }
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) throw Error(`${file} is not a regular file (symlinks and folders are not snapshotted)`);
    const working = git(['hash-object', '--', file]).trim();
    if (working === master) continue; // Only differs from a lagging HEAD: master already has it.
    // A shared checkout's files can hold a committed version that is older or
    // newer than master's (pushes from an isolated index leave HEAD behind).
    // That is not a local edit; snapshotting it would revert master. Only
    // content no branch has ever committed counts as a local change.
    if (committedVersions(file).has(working)) { stale.push(file); continue; }
    // A local edit made on an older version: master has changed the file since,
    // so snapshotting it would undo master's change. Leave it out and say so.
    const head = blobAt('HEAD', file);
    if (master && head && head !== master) { behind.push(file); continue; }
    entries.push({ file, change: master ? 'modified' : 'added', mode: stat.mode & 0o111 ? '100755' : '100644' });
  }
  if (stale.length) console.log(`Left out ${stale.length} file(s) that hold another committed version (master's version is used): ${stale.slice(0, 8).join(', ')}${stale.length > 8 ? ', …' : ''}`);
  if (behind.length) console.log(`Left out ${behind.length} file(s) edited on an older version than master's (including them would undo master's change; rebase the edit first):\n${behind.map(file => `  ${file}`).join('\n')}`);
  if (!entries.length) throw Error('No local changes differ from origin/master; deploy origin/master itself instead');

  console.log(`Staging snapshot of ${entries.length} local file(s) on origin/master ${base.slice(0, 12)}:`);
  for (const entry of entries) console.log(`  ${entry.change.padEnd(8)} ${entry.file}`);
  if (dryRun) return;

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'staging-snapshot-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(directory, 'index') };
    git(['read-tree', base], { env });
    for (const entry of entries) {
      if (entry.change === 'deleted') { git(['update-index', '--force-remove', '--', entry.file], { env }); continue; }
      const blob = git(['hash-object', '-w', '--', entry.file]).trim();
      git(['update-index', '--add', '--cacheinfo', `${entry.mode},${blob},${entry.file}`], { env });
    }
    const tree = git(['write-tree'], { env }).trim();
    const message = `Staging snapshot on ${base.slice(0, 12)} (${entries.length} local file(s))\n\n` +
      'Staging only; Production stages refuse this commit.\n\n' + entries.map(entry => `* ${entry.change} ${entry.file}`).join('\n') + '\n';
    require('../dev/scan-git-content.cjs').scanTree(root, base, tree, message);
    const commit = git(['commit-tree', tree, '-p', base, '-F', '-'], { input: message }).trim();
    const ref = `refs/heads/release/staging-${commit}`;
    git(['push', '-q', 'origin', `${commit}:${ref}`]);
    console.log(`\nPushed ${commit} to ${ref.slice('refs/heads/'.length)}.`);
    console.log('Build and publish it to Staging:');
    let mike = 'mike.<tailnet>.ts.net';
    try { mike = require('../lib/tailnet.cjs').tailnetHost('mike'); } catch { /* print the placeholder */ }
    console.log(`  ssh aglit@${mike} 'node - --source ${commit}' < scripts/pipelines/urgent-staging-release.cjs`);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

try { main(); } catch (error) { console.error(`staging-snapshot: ${error.message}`); process.exitCode = 1; }
