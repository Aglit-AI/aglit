'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// These are the standalone tool build's source and workspace dependency closure.
// Keep build orchestration and the lockfile in the key as well as tool sources.
const INPUTS = [
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc',
  'tsconfig.json', 'tsconfig.base.json',
  'packages/default-workspace', 'packages/root-workspace', 'packages/sdk',
  'packages/types', 'packages/crypto', 'packages/public-api-client',
  'scripts/build', 'scripts/sync', 'scripts/tools', 'scripts/workspaces',
  'scripts/deploy/action-tools-artifact-cache.cjs',
];

function artifactKey({ env = process.env, gitRoot, skipChecks = false }) {
  // Working trees and caller-provided changed-file lists cannot attest artifacts.
  if (env.AGLIT_DEPLOY_COMMITTED_SOURCE !== '1' ||
      env.AGLIT_DEPLOY_ALLOW_PREPARED_REUSE !== '1' ||
      !/^[a-f0-9]{40}$/.test(env.AGLIT_DEPLOY_SOURCE_COMMIT || '')) return null;
  // Fail closed if a future package adds a workspace dependency outside this
  // reviewed closure. External versions are bound by pnpm-lock.yaml below.
  for (const directory of INPUTS.filter(input => input.startsWith('packages/'))) {
    const manifest = JSON.parse(execFileSync('git', [
      'show', `${env.AGLIT_DEPLOY_SOURCE_COMMIT}:${directory}/package.json`,
    ], { cwd: gitRoot, timeout: 5000, maxBuffer: 1024 * 1024 }));
    for (const [name, version] of Object.entries({ ...manifest.dependencies,
      ...manifest.devDependencies, ...manifest.optionalDependencies })) {
      if (String(version).startsWith('workspace:') &&
          !INPUTS.includes(`packages/${name.replace(/^@aglit-ai\//, '')}`)) {
        throw new Error(`Uncovered action-tool workspace dependency: ${name}`);
      }
    }
  }
  const tree = execFileSync('git', [
    'ls-tree', '-rz', env.AGLIT_DEPLOY_SOURCE_COMMIT, '--', ...INPUTS,
  ], { cwd: gitRoot, timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
  if (!tree.length) return null;
  const context = JSON.stringify({ schema: 2, node: process.version,
    checks: skipChecks ? 'skipped' : 'required',
    platform: process.platform, arch: process.arch,
    aglitEnv: env.AGLIT_ENV || '', nodeEnv: env.NODE_ENV || '',
  });
  return crypto.createHash('sha256').update(context).update(tree).digest('hex');
}

// Stream file contents to avoid buffering the standalone resource tree in RAM.
// Reject links/special files so a cache cannot import bytes outside its closure.
function fingerprint(root) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(256 * 1024);
  let files = 0;
  let bytes = 0;
  const walk = relative => {
    const directory = path.join(root, relative);
    for (const name of fs.readdirSync(directory).sort()) {
      const child = path.join(relative, name);
      const full = path.join(root, child);
      const stat = fs.lstatSync(full);
      hash.update(JSON.stringify([child.split(path.sep).join('/'), stat.mode & 0o777,
        stat.isDirectory() ? 'directory' : 'file', stat.isDirectory() ? 0 : stat.size]));
      if (stat.isDirectory()) { walk(child); continue; }
      if (!stat.isFile()) throw new Error(`Unsupported artifact entry: ${child}`);
      const fd = fs.openSync(full, 'r');
      try {
        let count;
        while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
          hash.update(buffer.subarray(0, count));
        }
      } finally { fs.closeSync(fd); }
      files++;
      bytes += stat.size;
    }
  };
  walk('');
  if (!files) throw new Error('Empty action-tool artifact');
  return { sha256: hash.digest('hex'), files, bytes };
}

function restore({ cacheRoot, key, destination, validate, log }) {
  if (!key) return false;
  const entry = path.join(cacheRoot, key);
  const temporary = `${destination}.cache-${process.pid}`;
  try {
    const receipt = JSON.parse(fs.readFileSync(path.join(entry, 'receipt.json'), 'utf8'));
    if (receipt.key !== key || receipt.schema !== 1) return false;
    fs.rmSync(temporary, { recursive: true, force: true });
    fs.cpSync(path.join(entry, 'resources'), temporary, { recursive: true, verbatimSymlinks: true });
    const actual = fingerprint(temporary);
    if (JSON.stringify(actual) !== JSON.stringify(receipt.fingerprint)) {
      throw new Error('artifact content differs from its receipt');
    }
    validate(temporary);
    fs.rmSync(destination, { recursive: true, force: true });
    fs.renameSync(temporary, destination);
    log(`Reused action-tool component ${key.slice(0, 12)}: ${actual.files} files, ${actual.bytes} bytes; no workspace compilation.`);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') log(`Action-tool component reuse deferred: ${error.message}`);
    return false;
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

function publish({ cacheRoot, key, source, log }) {
  if (!key) return;
  const temporary = path.join(cacheRoot, `${key}.${process.pid}.tmp`);
  try {
    fs.mkdirSync(cacheRoot, { recursive: true });
    fs.rmSync(temporary, { recursive: true, force: true });
    fs.cpSync(source, path.join(temporary, 'resources'), { recursive: true, verbatimSymlinks: true });
    const receipt = { schema: 1, key, createdAt: new Date().toISOString(),
      fingerprint: fingerprint(path.join(temporary, 'resources')) };
    fs.writeFileSync(path.join(temporary, 'receipt.json'), `${JSON.stringify(receipt)}\n`);
    // Deploy's shared lock serializes publishers. Replace an invalid prior entry
    // only after the complete replacement has been built and verified.
    fs.rmSync(path.join(cacheRoot, key), { recursive: true, force: true });
    fs.renameSync(temporary, path.join(cacheRoot, key));
    log(`Saved action-tool component ${key.slice(0, 12)} for subsequent committed releases.`);
    // This cache is private to the shared deploy lock. Keep the current artifact
    // and the previous two; never traverse or delete unknown sibling content.
    const older = fs.readdirSync(cacheRoot).filter(name => name !== key && /^[a-f0-9]{64}$/.test(name))
      .flatMap(name => {
        try {
          const entry = path.join(cacheRoot, name);
          if (!fs.lstatSync(entry).isDirectory() || fs.lstatSync(entry).isSymbolicLink()) return [];
          if (fs.readdirSync(entry).sort().join(',') !== 'receipt.json,resources') return [];
          const receipt = JSON.parse(fs.readFileSync(path.join(entry, 'receipt.json'), 'utf8'));
          if (receipt.schema !== 1 || receipt.key !== name || !Number.isFinite(Date.parse(receipt.createdAt))) return [];
          return [{ name, createdAt: Date.parse(receipt.createdAt) }];
        } catch { return []; }
      }).sort((a, b) => b.createdAt - a.createdAt);
    for (const entry of older.slice(2, 4)) {
      fs.rmSync(path.join(cacheRoot, entry.name), { recursive: true, force: true });
      log(`Retired obsolete action-tool component ${entry.name.slice(0, 12)}.`);
    }
  } catch (error) {
    log(`Action-tool component cache write deferred: ${error.message}`);
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
}

module.exports = { artifactKey, fingerprint, restore, publish, INPUTS };
