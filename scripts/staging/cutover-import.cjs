'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const hex = /^[a-f0-9]{64}$/;
const sha = value => createHash('sha256').update(value).digest('hex');

function privateDirectory(directory) {
  const s = fs.lstatSync(directory);
  if (!s.isDirectory() || s.uid !== process.getuid() || s.mode & 0o077 ||
      fs.realpathSync(directory) !== directory) throw Error('Original private migration directory required');
  return directory;
}

function receipt(directory, name) {
  privateDirectory(directory);
  const file = path.join(directory, name);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const s = fs.fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || s.mode & 0o077 || s.size > 16384) {
      throw Error('Original private migration receipt required');
    }
    const bytes = fs.readFileSync(fd);
    const value = JSON.parse(bytes);
    if (value.version !== 1) throw Error('Migration receipt version differs');
    return {value, sha256:sha(bytes)};
  } finally { fs.closeSync(fd); }
}

// Read back the immutable acceptance receipts without starting either engine.
// The deployment journal supplies the expected candidate and original revision.
function reopenFrozenImport({root,captureDir,binding}) {
  privateDirectory(root);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(binding?.owner) ||
      ![binding.bindingSha256,binding.candidateArtifactSha256,binding.previousArtifactSha256].every(value => hex.test(value)) ||
      ![binding.candidateSourceSha,binding.previousSourceSha].every(value => /^[a-f0-9]{40}$/.test(value))) {
    throw Error('Exact original Staging cutover binding required');
  }
  const name = path.basename(captureDir);
  if (path.dirname(captureDir) !== root || !/^consistent-[1-9][0-9]*$/.test(name)) {
    throw Error('Original frozen import directory required');
  }
  const engine = privateDirectory(path.join(root,`${name}-engine`));
  const depot = privateDirectory(path.join(engine,'depot'));
  const result = receipt(engine,'cutover-import.json').value;
  const capture = receipt(captureDir,'capture.json');
  const r2 = receipt(engine,'qualification.json');
  const kv = receipt(path.join(root,`${name}-kv-verified`),'qualification.json');
  const durable = receipt(path.join(root,`${name}-do-verified`),'qualification.json');
  if (result.purpose !== 'frozen-staging-import' || result.liveCutover !== false ||
      result.transferOwner !== binding.owner || result.bindingSha256 !== binding.bindingSha256 ||
      result.candidateSourceSha !== binding.candidateSourceSha ||
      result.candidateArtifactSha256 !== binding.candidateArtifactSha256 ||
      result.sourceSha !== binding.previousSourceSha || result.artifactSha256 !== binding.previousArtifactSha256 ||
      capture.value.sourceSha !== result.sourceSha || capture.value.artifactSha256 !== result.artifactSha256 ||
      result.captureSha256 !== capture.sha256 || result.r2QualificationSha256 !== r2.sha256 ||
      result.kvQualificationSha256 !== kv.sha256 || result.durableQualificationSha256 !== durable.sha256) {
    throw Error('Frozen Staging import custody or receipt differs');
  }
  return {engine,depot,result};
}

// Run only while the registered installer still owns the frozen original.
// Qualification writes to a new private engine, never to either live runtime.
async function importFrozen({root, captureDir, capture, binding, options, run, assertBound}) {
  privateDirectory(root);
  const child = value => {
    if (typeof value !== 'string' || path.dirname(value) !== root) throw Error('Original migration child required');
    return privateDirectory(value);
  };
  child(captureDir);
  const name = path.basename(captureDir);
  const saved = receipt(captureDir, 'capture.json');
  if (!/^consistent-[1-9][0-9]*$/.test(name) || saved.value.purpose !== 'consistent-staging-capture' ||
      saved.value.consistentSnapshot !== true || saved.value.liveCutover !== false ||
      JSON.stringify(saved.value) !== JSON.stringify(capture) ||
      capture.sourceSha !== binding.previousSourceSha || capture.artifactSha256 !== binding.previousArtifactSha256 ||
      !hex.test(capture.sourceDatabasesSha256)) throw Error('Exact frozen source receipt required');
  const snapshot = {};
  for (const [key,suffix] of [['r2','r2'],['kv','kv'],['durable','do']]) {
    const leaf = `${name}-${suffix}`;
    if (capture.stores?.[key] !== leaf) throw Error('Frozen store receipt paths differ');
    snapshot[key] = child(path.join(root, leaf));
  }
  const {tools, seed, seedSnapshot, baseSnapshot, identitiesFile = 'identities-passkeys.json'} = options;
  child(tools);
  if (seed !== undefined || seedSnapshot !== undefined || baseSnapshot !== undefined) {
    child(seed); child(seedSnapshot); child(baseSnapshot);
  }
  if (!/^identities-passkeys(?:-[a-z0-9]{1,32})?\.json$/.test(identitiesFile)) throw Error('Original durable identity file required');
  const sourceR2 = receipt(snapshot.r2, 'snapshot.json').value;
  const sourceKv = receipt(snapshot.kv, 'snapshot.json').value;
  const sourceDurable = receipt(snapshot.durable, 'qualification.json').value;
  const engine = path.join(root, `${name}-engine`);
  const kv = path.join(root, `${name}-kv-verified`);
  const durable = path.join(root, `${name}-do-verified`);
  if ([engine,kv,durable].some(file => fs.existsSync(file))) throw Error('Fresh isolated import destinations required');
  if (sourceDurable.purpose !== 'durable-object-qualification' || !Number.isSafeInteger(sourceDurable.objectsExported) ||
      sourceDurable.objectsExported < 1 || sourceR2.complete !== true || (sourceR2.thin && !seed)) {
    throw Error('Complete frozen inputs required');
  }
  await assertBound();
  await run('resolve-durable-snapshot-names.cjs', ['--snapshot',snapshot.durable,'--out-file',identitiesFile]);
  await assertBound();
  await run('qualify-r2-restore.cjs', ['--tools',tools,'--out',engine,
    ...(seed ? ['--snapshot',baseSnapshot,'--seed',seed,'--seed-snapshot',seedSnapshot,'--updated',snapshot.r2] : ['--snapshot',snapshot.r2])]);
  const r2Proof = receipt(engine, 'qualification.json');
  if (sourceR2.purpose !== 'r2-source-projection' || sourceR2.complete !== true ||
      !hex.test(sourceR2.logicalSha256) || r2Proof.value.purpose !== 'r2-restore-qualification' ||
      r2Proof.value.completeSourceProjection !== true || r2Proof.value.allPayloadsVerified !== true ||
      r2Proof.value.originalMetadataPreserved !== true || r2Proof.value.unmodifiedRuntimeVerified !== true ||
      r2Proof.value.logicalSha256 !== sourceR2.logicalSha256 || r2Proof.value.objectsRestored !== sourceR2.archivedObjects) {
    throw Error('Full unmodified runtime R2 qualification required');
  }
  await assertBound();
  await run('qualify-kv-restore.cjs', ['--tools',tools,'--snapshot',snapshot.kv,'--out',kv,
    '--engine-store',engine,'--r2-snapshot',snapshot.r2]);
  const kvProof = receipt(kv, 'qualification.json');
  if (sourceKv.purpose !== 'kv-source-projection' || !hex.test(sourceKv.logicalSha256) ||
      kvProof.value.purpose !== 'kv-restore-qualification' || kvProof.value.logicalEquivalenceVerified !== true ||
      kvProof.value.expirationAndMetadataPreserved !== true || kvProof.value.sharedR2Engine !== true ||
      kvProof.value.twoLocalClientsVerified !== true || kvProof.value.clientReconnectedAfterEngineRestart !== true ||
      kvProof.value.unauthorizedReadRejected !== true || kvProof.value.unauthorizedEngineReadRejected !== true ||
      kvProof.value.logicalSha256 !== sourceKv.logicalSha256 ||
      kvProof.value.recordsRestored + kvProof.value.expiredNaturally !== sourceKv.records ||
      kvProof.value.r2MetadataVerifiedAfterRestart !== sourceR2.archivedObjects) throw Error('Qualified shared KV import required');
  await assertBound();
  await run('qualify-durable-restore.cjs', ['--tools',tools,'--snapshot',snapshot.durable,'--out',durable,
    '--engine-store',engine,'--identities-file',identitiesFile]);
  const durableProof = receipt(durable, 'qualification.json');
  if (durableProof.value.purpose !== 'durable-restore-qualification' || durableProof.value.logicalEquivalenceVerified !== true ||
      durableProof.value.namedObjectsPreserved !== true || durableProof.value.sharedR2Engine !== true ||
      durableProof.value.objectsRestored !== sourceDurable.objectsExported) {
    throw Error('Qualified shared Durable Object import required');
  }
  await assertBound();
  privateDirectory(path.join(engine,'depot'));
  const result = {version:1,purpose:'frozen-staging-import',liveCutover:false,
    transferOwner:binding.owner,bindingSha256:binding.bindingSha256,
    candidateSourceSha:binding.candidateSourceSha,candidateArtifactSha256:binding.candidateArtifactSha256,
    sourceSha:capture.sourceSha, artifactSha256:capture.artifactSha256, captureSha256:saved.sha256,
    r2QualificationSha256:r2Proof.sha256, kvQualificationSha256:kvProof.sha256,
    durableQualificationSha256:durableProof.sha256, objectsRestored:r2Proof.value.objectsRestored,
    recordsRestored:kvProof.value.recordsRestored, expiredNaturally:kvProof.value.expiredNaturally,
    durableObjectsRestored:durableProof.value.objectsRestored};
  const fd = fs.openSync(path.join(engine,'cutover-import.json'), 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(result)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  const dirFd = fs.openSync(engine,fs.constants.O_RDONLY);
  try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  return reopenFrozenImport({root,captureDir,binding});
}

module.exports = {importFrozen,reopenFrozenImport};
