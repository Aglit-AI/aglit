'use strict';

const path = require('node:path');
const { buildSourceDirectory, readRetainedRunSources, recordedBuildSourceDirectory, recordedRunSourceDirectories, readBuildSourceReceipt } = require('./pipeline-build-source.cjs');
const { createCheckoutSelector } = require('./pipeline-checkout-selector.cjs');
const { isRehearsalBranch } = require('./pipeline-open-runs.cjs');

function readCheckoutReceipt(readReceipt, directory) {
  const receipt = readReceipt(directory);
  const commonDirectory = receipt?.commonDirectory;
  if (process.platform !== 'win32' || typeof commonDirectory !== 'string' || !/^[a-z]:\//iu.test(commonDirectory) ||
      commonDirectory.includes('\\')) return receipt;
  const native = commonDirectory.replaceAll('/', '\\');
  return path.normalize(native) === native ? { ...receipt, commonDirectory: native } : receipt;
}

function recordedCheckoutOwner(run, directory) {
  if (typeof run.cacheDirectory !== 'string' || !path.isAbsolute(run.cacheDirectory) ||
      path.normalize(run.cacheDirectory) !== run.cacheDirectory ||
      typeof run.configRevision !== 'string' || !/^[a-f0-9]{64}$/u.test(run.configRevision) ||
      run.cacheReuse?.source?.layout !== 'reusable-v1' || !Array.isArray(run.nodes)) return;
  if (buildSourceDirectory(run.cacheDirectory, run.buildDirectory) !== run.buildDirectory) return;
  const owner = lane => `${run.pipelineId}-${lane}-${run.configRevision.slice(0, 8)}`;
  if (directory === run.buildDirectory) return owner('source');
  for (const branch of new Set(run.nodes.map(node => node.branch).filter(Boolean))) {
    const branchRoot = path.join(run.cacheDirectory, 'branches', branch,
      ...(isRehearsalBranch(run, branch) ? ['rehearsal-runs', run.id] : []));
    if (recordedBuildSourceDirectory(run, branch, branchRoot) === directory) return owner(branch.replace(/\//gu, '-'));
  }
}
function checkoutGitBindingMatches(directory, sourceCommit, commonDirectory) {
  if (typeof commonDirectory !== 'string' || !path.isAbsolute(commonDirectory) ||
      path.normalize(commonDirectory) !== commonDirectory || /[\r\n]/u.test(commonDirectory)) return false;
  const git = path.join(directory, '.git');
  const info = path.join(git, 'objects', 'info');
  const fs = require('node:fs');
  for (const parent of [git, path.dirname(info), info]) {
    const stat = fs.lstatSync(parent);
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(parent) !== parent) return false;
  }
  const matches = (file, expected) => {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size !== Buffer.byteLength(expected)) return false;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const current = fs.fstatSync(fd);
      if (!current.isFile() || current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size) return false;
      const text = Buffer.alloc(stat.size);
      return fs.readSync(fd, text, 0, text.length, 0) === text.length && text.toString('utf8') === expected;
    } finally { fs.closeSync(fd); }
  };
  return matches(path.join(git, 'HEAD'), sourceCommit + '\n') &&
    matches(path.join(info, 'alternates'), path.join(commonDirectory, 'objects') + '\n');
}

function collectCheckoutRecords({ pipelines, readRun, resolveDetachedNamespace, readReceipt = readBuildSourceReceipt, deadline }) {
  if (!pipelines || typeof pipelines !== 'object' || Array.isArray(pipelines) ||
      ![readRun, resolveDetachedNamespace, readReceipt].every(callback => typeof callback === 'function') ||
      !Number.isFinite(deadline)) throw Error('Bound Pipeline checkout inventory required');
  const checkDeadline = () => {
    if (Date.now() >= deadline) throw Error('Pipeline checkout inventory deadline exceeded');
  };
  const reads = new Map();
  const claims = new Map();
  for (const [pipelineId, pipeline] of Object.entries(pipelines)) {
    checkDeadline();
    if (pipeline?.id !== pipelineId || !Array.isArray(pipeline.runIds)) throw Error('Original Pipeline run index required');
    const runs = pipeline.runIds.map(runId => {
      checkDeadline();
      const run = readRun(pipelineId, runId);
      if (run?.id !== runId || run.pipelineId !== pipelineId) throw Error('Original Pipeline source run missing');
      return run;
    });
    const successors = new Map();
    for (const run of runs) {
      if (run.previousRunId && !run.imported && !run.historicalOnly) {
        const prior = successors.get(run.previousRunId);
        if (!prior || Date.parse(run.startedAt) > Date.parse(prior.startedAt)) successors.set(run.previousRunId, run);
      }
    }
    for (const run of runs) {
      checkDeadline();
      if (run.imported || run.historicalOnly || run.cacheReuse?.source?.layout !== 'reusable-v1') continue;
      const scope = resolveDetachedNamespace(pipeline, run);
      if (scope?.namespaceDetached !== true || scope.cacheDirectory !== run.cacheDirectory ||
          scope.pipelineId !== pipelineId || scope.repositoryId !== run.repositoryId) continue;
      const retired = pipeline.removedSourceCommit && pipeline.removedSourceCommit === run.retiredBySourceCommit;
      const successor = successors.get(run.id);
      for (const directory of recordedRunSourceDirectories(run)) {
        checkDeadline();
        const expectedOwner = recordedCheckoutOwner(run, directory);
        if (!expectedOwner) continue;
        if (!reads.has(directory)) {
          try { reads.set(directory, readCheckoutReceipt(readReceipt, directory)); }
          catch (error) { if (error.code !== 'ENOENT') throw error; reads.set(directory, null); }
        }
        const receipt = reads.get(directory);
        if (!receipt || receipt.directory !== directory || receipt.sourceCommit !== run.sourceCommit ||
            receipt.owner !== expectedOwner || receipt.repository !== scope.verifiedRepository ||
            receipt.commonDirectory !== scope.verifiedCommonDirectory) continue;
        if (claims.has(directory)) { claims.set(directory, null); continue; }
        claims.set(directory, (retired || successor) ? {
          pipelineId, runId: run.id, directory, disposition: retired ? 'retired' : 'superseded',
          successorRunId: retired ? undefined : successor.id, namespaceDetached: true,
          verifiedRepository: scope.verifiedRepository, verifiedCommonDirectory: scope.verifiedCommonDirectory,
        } : null);
      }
    }
  }
  return [...claims.values()].filter(Boolean);
}
function resolveDetachedCheckoutNamespace({ pipeline, run, namespaceRoot, currentNamespace, repository }) {
  if (!pipeline || !run || run.pipelineId !== pipeline.id || run.repositoryId !== pipeline.repositoryId ||
      repository?.id !== run.repositoryId || ![namespaceRoot, currentNamespace, run.cacheDirectory,
        repository.directory].every(value => typeof value === 'string' && path.isAbsolute(value) &&
          path.normalize(value) === value)) return null;
  const relative = path.relative(namespaceRoot, run.cacheDirectory);
  const epochName = /^source-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
  if (run.cacheDirectory !== namespaceRoot && (!epochName.test(relative) ||
      path.join(namespaceRoot, relative) !== run.cacheDirectory)) return null;
  const retired = pipeline.retiredSourceNamespace === true &&
    /^[a-f0-9]{40}$/u.test(pipeline.removedSourceCommit || '') &&
    pipeline.removedSourceCommit === run.retiredBySourceCommit;
  if (!retired) {
    if (run.cacheDirectory === currentNamespace || !currentNamespace.startsWith(namespaceRoot + path.sep)) return null;
    const epoch = path.relative(namespaceRoot, currentNamespace);
    if (!epochName.test(epoch) || path.join(namespaceRoot, epoch) !== currentNamespace) return null;
  }
  return { namespaceDetached: true, cacheDirectory: run.cacheDirectory, pipelineId: pipeline.id,
    repositoryId: repository.id, verifiedRepository: repository.directory,
    verifiedCommonDirectory: repository.directory };
}

function planCheckoutReclaim({ pipelinesRoot, pipelines, readRun, currentPaths, additionalPins,
  checkoutRecords, readReceipt = readBuildSourceReceipt }) {
  if (![currentPaths, additionalPins, checkoutRecords].every(Array.isArray) || typeof readReceipt !== 'function') {
    throw Error('Complete Pipeline checkout and custody inventory required');
  }
  const retainedPaths = [...readRetainedRunSources(pipelines, readRun), ...additionalPins];
  const claims = [];
  for (const entry of checkoutRecords) {
    const { pipelineId, runId, directory, disposition,
      successorRunId, verifiedRepository, verifiedCommonDirectory } = entry;
    const pipeline = Object.hasOwn(pipelines, pipelineId) ? pipelines[pipelineId] : undefined;
    if (!pipeline || !Array.isArray(pipeline.runIds) || !pipeline.runIds.includes(runId) ||
        path.basename(directory) !== 'source') continue;
    const run = readRun(pipelineId, runId);
    if (!run || run.id !== runId || run.pipelineId !== pipelineId) throw Error('Original Pipeline source run missing');
    const successors = [];
    if (successorRunId !== undefined) {
      if (!pipeline.runIds.includes(successorRunId)) throw Error('Original Pipeline successor missing');
      const successor = readRun(pipelineId, successorRunId);
      if (!successor || successor.id !== successorRunId || successor.pipelineId !== pipelineId) {
        throw Error('Original Pipeline successor missing');
      }
      successors.push(successor);
    }
    const recordedPaths = recordedRunSourceDirectories(run);
    if (!recordedPaths.includes(directory)) continue;
    const expectedOwner = recordedCheckoutOwner(run, directory);
    if (!expectedOwner) continue;
    const producerRoot = run.cacheDirectory;
    let receipt;
    try {
      receipt = readCheckoutReceipt(readReceipt, directory);
      if (!checkoutGitBindingMatches(directory, run.sourceCommit, verifiedCommonDirectory)) continue;
    }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    claims.push({ pipeline, run, directory, producerRoot, expectedOwner, disposition, successors, recordedPaths,
      receipt, verifiedRepository, verifiedCommonDirectory,
      namespaceDetached: entry.namespaceDetached === true });
  }
  return createCheckoutSelector()({ pipelinesRoot, retainedPaths, currentPaths, claims });
}

function reclaimCheckoutCandidate(candidate, { readInventory, assertWriterExclusion, inspect, remove, deadline }) {
  const identity = entry => JSON.stringify([entry.directory, entry.pipelineId, entry.runId,
    entry.disposition, entry.sourceCommit, entry.configRevision]);
  if (!candidate || ![readInventory, assertWriterExclusion, inspect, remove].every(callback => typeof callback === 'function') ||
      !Number.isFinite(deadline)) throw Error('Bound Pipeline checkout execution required');
  const expected = identity(candidate);
  const directory = candidate.directory;
  const authorize = () => {
    if (Date.now() >= deadline || assertWriterExclusion(directory) !== true) return false;
    return planCheckoutReclaim(readInventory()).some(entry => identity(entry) === expected) &&
      Date.now() < deadline && assertWriterExclusion(directory) === true;
  };
  if (!authorize()) return null;
  const { fingerprint } = inspect(directory, { deadline });
  if (!authorize()) return null;
  return remove(directory, { deadline, fingerprint, authorize });
}

function runCheckoutReclaim({ readInventory, assertWriterExclusion, inspect, remove, deadline, onDeferred = () => {} }) {
  if (Date.now() >= deadline || assertWriterExclusion() !== true) return null;
  const candidates = planCheckoutReclaim(readInventory());
  for (const candidate of candidates) {
    if (Date.now() >= deadline || assertWriterExclusion() !== true) break;
    try {
      const payload = reclaimCheckoutCandidate(candidate, { readInventory, assertWriterExclusion, inspect, remove, deadline });
      if (payload) return { candidate, payload };
    } catch (error) {
      onDeferred(candidate, error);
      return null;
    }
  }
  return null;
}

module.exports = { checkoutGitBindingMatches, collectCheckoutRecords, planCheckoutReclaim, reclaimCheckoutCandidate,
  resolveDetachedCheckoutNamespace, runCheckoutReclaim };
