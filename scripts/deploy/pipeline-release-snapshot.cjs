'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const files = require('./package-receipt-files.cjs');
const receipts = require('./package-build-receipt.cjs');
const { descriptor } = require('../../packages/desktop-app/shared/desktop-environment.cjs');
const { need } = files;

const runPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const kind = 'aglit-pipeline-desktop-release-snapshot-v1';
const maxAssetBytes = 8 * 1024 ** 3;

function binding({ snapshotRoot, runId, sourceRoot, sourceCommit, platform, scopes }) {
  need(runPattern.test(runId || '') && /^[a-f0-9]{40}$/.test(sourceCommit || '') &&
    ['mac', 'win'].includes(platform) && Array.isArray(scopes) && scopes.length > 0 &&
    scopes.every(scope => ['default', 'staging'].includes(scope)) && new Set(scopes).size === scopes.length,
  'Exact Desktop build snapshot identity required');
  files.canonical(snapshotRoot);
  need(typeof sourceRoot === 'string' && path.isAbsolute(sourceRoot) && path.normalize(sourceRoot) === sourceRoot,
    'Original Desktop source path required');
  need(snapshotRoot !== sourceRoot && !snapshotRoot.startsWith(sourceRoot + path.sep) &&
    !sourceRoot.startsWith(snapshotRoot + path.sep), 'Snapshot storage must be separate from the run checkout');
  return { directory: path.join(snapshotRoot, runId), identity: { kind, runId, sourceRoot, sourceCommit, platform, scopes: [...scopes].sort() } };
}

const selectorName = '.build-receipt.json';

function selections(identity, directory) {
  return identity.scopes.map(scope => {
    const environment = scope === 'staging' ? descriptor('staging') : undefined;
    const selector = directory ? path.join(directory, scope, selectorName) :
      receipts.stateFileFor(identity.sourceRoot, 'desktop-app', identity.sourceCommit, environment);
    if (directory) {
      files.directory(path.dirname(selector), true);
      readOnly(selector);
    }
    const held = files.read(selector);
    need(held, 'Original Desktop build selector required for snapshot');
    const built = JSON.parse(held.bytes);
    receipts.validateBuild(built, 'desktop-app', identity.platform);
    need(built.source === identity.sourceCommit && JSON.stringify(built.aglitDesktopEnvironment) === JSON.stringify(environment),
      'Desktop snapshot selector belongs to another source or environment');
    return { scope, selector, held, built };
  });
}

function manifest(identity, selected) {
  return { ...identity, selections: selected.map(({ scope, held, built }) => ({ scope, selectorSha256: held.sha256, assets: built.assets })) };
}

function readOnly(file, directory = false) {
  const stat = fs.lstatSync(file);
  need((directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1) && !stat.isSymbolicLink() &&
    (directory && process.platform === 'win32' || !(stat.mode & 0o222)), 'Original read-only Desktop snapshot entry required');
}

async function holdSnapshot({ directory, identity }, expectedDigest) {
  files.directory(directory, true);
  readOnly(directory, true);
  const evidencePath = path.join(directory, 'snapshot.json');
  const evidence = files.read(evidencePath);
  need(evidence && (!expectedDigest || evidence.sha256 === expectedDigest), 'Desktop snapshot differs from the original build seal');
  const selected = selections(identity, directory);
  need(evidence && evidence.bytes.equals(Buffer.from(JSON.stringify(manifest(identity, selected)) + '\n')),
    'Desktop snapshot manifest differs from this run and its original selectors');
  readOnly(evidencePath);
  const holdings = [];
  try {
    need(fs.readdirSync(directory).sort().join('\0') === [...identity.scopes, 'snapshot.json'].sort().join('\0'),
      'Unexpected Desktop snapshot entries');
    for (const entry of selected) {
      const output = path.join(directory, entry.scope);
      files.directory(output, true);
      readOnly(output, true);
      const names = entry.built.assets.map(asset => asset.name);
      need(fs.readdirSync(output).sort().join('\0') === [...names, selectorName].sort().join('\0'), 'Unexpected Desktop snapshot assets');
      for (const name of names) readOnly(path.join(output, name));
      const held = await files.holdAssets(output, names, maxAssetBytes);
      holdings.push({ entry, output, held });
      need(held.assets.every((asset, index) => {
        const original = entry.built.assets[index];
        return asset.name === original.name && asset.size === original.size && asset.sha256 === original.sha256;
      }), 'Desktop snapshot assets differ from the original build');
    }
    const assertUnchanged = () => {
      files.unchanged(evidencePath, evidence);
      readOnly(evidencePath);
      readOnly(directory, true);
      for (const { entry, output, held } of holdings) {
        files.unchanged(entry.selector, entry.held);
        readOnly(entry.selector);
        readOnly(output, true);
        held.assertUnchanged();
      }
    };
    assertUnchanged();
    return { sha256: evidence.sha256, assetsByScope: Object.fromEntries(holdings.map(({ entry, output }) => [entry.scope, output])),
      assertUnchanged, close: () => holdings.forEach(item => item.held.close()) };
  } catch (error) {
    holdings.forEach(item => item.held.close());
    throw error;
  }
}

async function seal(options) {
  const target = binding(options);
  files.directory(target.identity.sourceRoot);
  const selected = selections(target.identity);
  await files.privateDirectory(options.snapshotRoot, true);
  if (!fs.existsSync(target.directory)) {
    const temporary = path.join(options.snapshotRoot, '.sealing-' + randomUUID());
    const outputs = [];
    files.exclusiveDirectory(temporary);
    try {
      for (const entry of selected) {
        const output = path.join(temporary, entry.scope);
        files.exclusiveDirectory(output);
        outputs.push(output);
        const selector = path.join(output, selectorName);
        files.exclusive(selector, entry.held.bytes);
        fs.chmodSync(selector, 0o400);
        for (const asset of entry.built.assets) {
          const original = path.join(entry.built.directory, asset.name);
          files.canonical(original);
          const stat = fs.lstatSync(original);
          need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size === asset.size &&
            stat.size <= maxAssetBytes, 'Original Desktop artifact required for snapshot');
          const copy = path.join(output, asset.name);
          await fs.promises.copyFile(original, copy, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
          fs.chmodSync(copy, 0o600);
          const fd = fs.openSync(copy, 'r+');
          try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
          fs.chmodSync(copy, 0o400);
        }
        files.syncDirectory(output);
        if (process.platform !== 'win32') fs.chmodSync(output, 0o500);
      }
      const evidencePath = path.join(temporary, 'snapshot.json');
      const evidenceBytes = JSON.stringify(manifest(target.identity, selected)) + '\n';
      files.exclusive(evidencePath, evidenceBytes);
      fs.chmodSync(evidencePath, 0o400);
      if (process.platform !== 'win32') fs.chmodSync(temporary, 0o500);
      const pending = await holdSnapshot({ ...target, directory: temporary });
      try {
        need(files.read(evidencePath)?.bytes.equals(Buffer.from(evidenceBytes)), 'Desktop snapshot manifest changed during sealing');
        for (const entry of selected) files.unchanged(entry.selector, entry.held);
        pending.assertUnchanged();
        need(!fs.existsSync(target.directory), 'Original run already has a Desktop snapshot');
        fs.renameSync(temporary, target.directory);
        files.syncDirectory(options.snapshotRoot);
        return pending.sha256;
      } finally { pending.close(); }
    } finally {
      if (fs.existsSync(temporary)) {
        fs.chmodSync(temporary, 0o700);
        for (const output of outputs) {
          fs.chmodSync(output, 0o700);
          if (process.platform === 'win32') for (const name of fs.readdirSync(output)) fs.chmodSync(path.join(output, name), 0o600);
        }
        const evidence = path.join(temporary, 'snapshot.json');
        if (process.platform === 'win32' && fs.existsSync(evidence)) fs.chmodSync(evidence, 0o600);
        fs.rmSync(temporary, { recursive: true, force: true });
      }
    }
  }
  const previous = await holdSnapshot(target);
  try {
    const original = files.read(path.join(target.directory, 'snapshot.json'));
    need(original?.bytes.equals(Buffer.from(JSON.stringify(manifest(target.identity, selected)) + '\n')),
      'Existing Desktop snapshot differs from the current original receipts');
    previous.assertUnchanged();
    return previous.sha256;
  } finally { previous.close(); }
}

async function open(options, sha256) {
  need(typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256), 'Original Desktop build snapshot digest required');
  const target = binding(options);
  return holdSnapshot(target, sha256);
}

module.exports = { seal, open };
