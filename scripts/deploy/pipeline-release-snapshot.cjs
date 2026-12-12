'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const files = require('./package-receipt-files.cjs');
const receipts = require('./package-build-receipt.cjs');
const { descriptor } = require('../../packages/desktop-app/shared/desktop-environment.cjs');
const { need } = files;
const { kind, binding, buildSnapshotOptions, publicationSourceDirectory, publicationBindingVariable,
  publicationBinding, publicationBindingFromEnvironment } = require('./pipeline-release-snapshot-binding.cjs');
const maxAssetBytes = 8 * 1024 ** 3;

const selectorName = '.build-receipt.json';
const inputBindingName = '.windows-native-input.json';

function windowsInput(identity, directory, selector, held) {
  if (!identity.requireWindowsInput) return undefined;
  const file = path.join(path.dirname(selector), directory ? inputBindingName : `windows-native-inputs-${held.sha256}.json`);
  if (directory) readOnly(file);
  const binding = files.read(file);
  need(binding, 'Original Windows native input binding required for snapshot');
  const record = JSON.parse(binding.bytes);
  const schema = require('./package-cd-windows-native-input.schema.json');
  need(record && Object.keys(record).sort().join(',') === 'buildReceiptSha256,kind,nativeBuildInputSha256,package,sourceCommit' &&
    record.kind === schema.$defs.buildBinding.properties.kind.const && record.package === 'desktop-app' &&
    record.sourceCommit === identity.sourceCommit && record.buildReceiptSha256 === held.sha256 &&
    typeof record.nativeBuildInputSha256 === 'string' && /^[a-f0-9]{64}$/.test(record.nativeBuildInputSha256),
  'Windows native input binding differs from this snapshot selector');
  return { file, held: binding };
}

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
    return { scope, selector, held, built, input: windowsInput(identity, directory, selector, held) };
  });
}

function manifest(identity, selected) {
  return { ...identity, selections: selected.map(({ scope, held, built, input }) => ({ scope, selectorSha256: held.sha256,
    assets: built.assets, ...(input ? { nativeInputBindingSha256: input.held.sha256 } : {}) })) };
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
      const entries = [...names, selectorName, ...(entry.input ? [inputBindingName] : [])].sort().join('\0');
      need(fs.readdirSync(output).sort().join('\0') === entries, 'Unexpected Desktop snapshot assets');
      for (const name of names) readOnly(path.join(output, name));
      const held = await files.holdAssets(output, names, maxAssetBytes);
      holdings.push({ entry, output, held, entries });
      need(held.assets.every((asset, index) => {
        const original = entry.built.assets[index];
        return asset.name === original.name && asset.size === original.size && asset.sha256 === original.sha256;
      }), 'Desktop snapshot assets differ from the original build');
    }
    const assertUnchanged = () => {
      files.unchanged(evidencePath, evidence);
      readOnly(evidencePath);
      readOnly(directory, true);
      for (const { entry, output, held, entries } of holdings) {
        files.unchanged(entry.selector, entry.held);
        readOnly(entry.selector);
        if (entry.input) {
          files.unchanged(entry.input.file, entry.input.held);
          readOnly(entry.input.file);
        }
        readOnly(output, true);
        need(fs.readdirSync(output).sort().join('\0') === entries, 'Unexpected Desktop snapshot assets');
        for (const asset of entry.built.assets) readOnly(path.join(output, asset.name));
        held.assertUnchanged();
      }
    };
    assertUnchanged();
    return { sha256: evidence.sha256, assetsByScope: Object.fromEntries(holdings.map(({ entry, output }) => [entry.scope, output])),
      receiptsByScope: Object.fromEntries(holdings.map(({ entry }) => [entry.scope, { selector: entry.selector, nativeInput: entry.input?.file }])),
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
        if (entry.input) {
          const input = path.join(output, inputBindingName);
          files.exclusive(input, entry.input.held.bytes);
          fs.chmodSync(input, 0o400);
        }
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
        for (const entry of selected) {
          files.unchanged(entry.selector, entry.held);
          if (entry.input) files.unchanged(entry.input.file, entry.input.held);
        }
        pending.assertUnchanged();
        need(!fs.existsSync(target.directory), 'Original run already has a Desktop snapshot');
        if (process.platform === 'win32') pending.close();
        fs.renameSync(temporary, target.directory);
        if (process.platform === 'win32') {
          const published = await holdSnapshot(target, pending.sha256);
          try { published.assertUnchanged(); } finally { published.close(); }
        }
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


// Windows publishes from the original build directory. Preserve the run's
// evidence after publication without creating another installer and ZIP.
// This record cannot be opened as a payload snapshot or authorize publication.
async function sealWindowsBuildEvidence(context) {
  const options = buildSnapshotOptions(context);
  const { identity, directory } = binding(options);
  need(process.platform === 'win32' && identity.platform === 'win' && identity.scopes.length === 1,
    'Single Windows Desktop build identity required');
  files.directory(identity.sourceRoot);
  const [entry] = selections(identity);
  const { scope, built, held, input } = entry;
  const evidenceKind = 'aglit-pipeline-windows-build-evidence-v1';
  const root = path.join(context.cacheDirectory, 'desktop-build-evidence');
  await files.privateDirectory(root);
  const file = path.join(root, identity.runId + '-' + scope + '.json');
  const bytes = Buffer.from(JSON.stringify({
    ...manifest(identity, [entry]), kind: evidenceKind,
    selector: held.bytes.toString('base64'), nativeInput: input.held.bytes.toString('base64'),
  }) + '\n');
  need(bytes.length <= 65536, 'Windows Desktop build evidence exceeds the private receipt limit');
  // Keep a pre-existing full seal on its original contract.
  if (fs.existsSync(directory)) {
    need(!files.read(file), 'Conflicting Windows Desktop build evidence');
    return sealPipelineBuild(context);
  }
  const markerPath = path.join(built.directory, 'uploaded-artifacts-deleted.json');
  const marker = scope === 'staging' ? files.read(markerPath) : null;
  let heldAssets;
  try {
    if (marker) {
      const record = JSON.parse(marker.bytes);
      need(receipts.consumingUpload(built, record, held.sha256) && record.upload.channel === 'staging',
        'Original consuming Windows Staging upload required');
    } else {
      heldAssets = await files.holdAssets(built.directory, built.assets.map(asset => asset.name), maxAssetBytes);
      need(heldAssets.assets.every((asset, i) => asset.name === built.assets[i].name &&
        asset.size === built.assets[i].size && asset.sha256 === built.assets[i].sha256),
        'Windows Desktop artifacts differ from the original build');
    }
    const assertOriginal = () => {
      files.unchanged(entry.selector, held);
      files.unchanged(input.file, input.held);
      if (marker) {
        files.unchanged(markerPath, marker);
        const names = fs.readdirSync(built.directory);
        need(names.length === 1 && names[0] === path.basename(markerPath), 'Unexpected files after Windows Staging upload');
      } else heldAssets.assertUnchanged();
    };
    assertOriginal();
    if (!files.read(file)) {
      files.exclusive(file, bytes);
      fs.chmodSync(file, 0o400);
    }
    const sealed = files.read(file);
    need(sealed?.bytes.equals(bytes), 'Windows Desktop evidence differs from this run');
    readOnly(file);
    assertOriginal();
    files.unchanged(file, sealed);
    return { kind: evidenceKind, runId: identity.runId, sourceCommit: identity.sourceCommit,
      platform: identity.platform, scope, sha256: sealed.sha256 };
  } finally { heldAssets?.close(); }
}

async function sealPipelineBuild(context) {
  const options = buildSnapshotOptions(context);
  const sha256 = await seal(options);
  const {runId, sourceCommit, platform} = options;
  return {kind, runId, sourceCommit, platform, sha256};
}

async function openPipelineBuild(context, evidence) {
  const options = buildSnapshotOptions(context);
  const {runId, sourceCommit, platform} = options;
  need(evidence && Object.keys(evidence).sort().join(',') === 'kind,platform,runId,sha256,sourceCommit' &&
    evidence.kind === kind && evidence.runId === runId && evidence.sourceCommit === sourceCommit && evidence.platform === platform,
    'Original run-bound Desktop build snapshot result required');
  return open(options, evidence.sha256);
}


async function publicationSnapshot(context, evidence, sourceRoot, prepare) {
  publicationBinding(context, evidence, sourceRoot);
  files.directory(sourceRoot);
  need(receipts.sourceHead(sourceRoot) === context.sourceCommit, 'Isolated Desktop publication source differs from the build');
  const snapshot = await openPipelineBuild(context, evidence);
  const stateDirectory = path.join(sourceRoot, '.deploy-state');
  try {
    if (prepare) await files.privateDirectory(stateDirectory, true);
    else files.directory(stateDirectory, true);
    const inputs = [];
    const select = (original, destination) => {
      const sealed = files.read(original);
      need(sealed, 'Original sealed Desktop publication receipt required');
      if (prepare && !files.read(destination)) files.exclusive(destination, sealed.bytes);
      const local = files.read(destination);
      need(local?.bytes.equals(sealed.bytes), 'Isolated Desktop publication receipt differs from the build seal');
      inputs.push({destination, local});
      return local;
    };
    for (const [scope, {selector, nativeInput}] of Object.entries(snapshot.receiptsByScope)) {
      const environment = scope === 'staging' ? descriptor(scope) : undefined;
      const destination = receipts.stateFileFor(sourceRoot, 'desktop-app', context.sourceCommit, environment);
      const selected = select(selector, destination);
      if (nativeInput) select(nativeInput, path.join(stateDirectory, `windows-native-inputs-${selected.sha256}.json`));
    }
    if (prepare) files.syncDirectory(stateDirectory);
    const assertUnchanged = () => {
      snapshot.assertUnchanged();
      for (const {destination, local} of inputs) files.unchanged(destination, local);
    };
    assertUnchanged();
    return {assetsByScope: snapshot.assetsByScope, assertUnchanged, close: snapshot.close};
  } catch (error) {
    snapshot.close();
    throw error;
  }
}

async function preparePipelinePublication(context, evidence, sourceRoot) {
  const snapshot = await publicationSnapshot(context, evidence, sourceRoot, true);
  snapshot.close();
}

const openPipelinePublication = (context, evidence, sourceRoot) => publicationSnapshot(context, evidence, sourceRoot, false);

module.exports = { seal, open, sealWindowsBuildEvidence, sealPipelineBuild, openPipelineBuild, publicationSourceDirectory, preparePipelinePublication,
  openPipelinePublication, publicationBindingVariable, publicationBinding, publicationBindingFromEnvironment };
