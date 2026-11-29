'use strict';

const nativePath = require('node:path');

const terminalRuns = new Set(['succeeded', 'failed', 'superseded', 'cancelled']);
const terminalCommands = new Set(['succeeded', 'failed', 'skipped', 'interrupted', 'cancelled']);
const hash = /^[a-f0-9]{40}$/;
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const ambiguousWindowsSegment = /[ .]$|~[0-9]+(?:\.|$)|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/iu;

function createCheckoutSelector(paths = nativePath, { macAliases = paths === nativePath && process.platform === 'darwin' } = {}) {
  const windows = paths.sep === '\\';
  function key(value) {
    if (typeof value !== 'string' || !paths.isAbsolute(value) || paths.normalize(value) !== value ||
        /[\x00-\x1f]/u.test(value) || value.endsWith(paths.sep) ||
        (windows && (!/^[a-z]:\\/i.test(value) || /[<>:"/|?*]/u.test(value.slice(3)) ||
          value.slice(3).split('\\').some(segment => ambiguousWindowsSegment.test(segment))))) {
      throw Error('Original absolute checkout path required');
    }
    return macAliases ? value.normalize('NFD').toLowerCase().normalize('NFD') : windows ? value.toLowerCase() : value;
  }
  const within = (entry, root) => entry.startsWith(root + paths.sep);
  const overlaps = (left, right) => left === right || within(left, right) || within(right, left);

  return function selectCheckoutReclaim({ pipelinesRoot, retainedPaths, currentPaths, claims }) {
    if (![retainedPaths, currentPaths, claims].every(Array.isArray)) throw Error('Complete checkout inventory required');
    const root = key(pipelinesRoot);
    const protectedPaths = [...retainedPaths, ...currentPaths].map(key);
    const selected = new Map();
    const seen = new Set();
    for (const claim of claims) {
      const { directory, producerRoot, pipeline, run, receipt, expectedOwner, disposition,
        successors = [], recordedPaths, verifiedRepository, verifiedCommonDirectory } = claim;
      const source = key(directory), namespace = key(producerRoot);
      if (seen.has(source)) throw Error('Duplicate checkout custody claims');
      seen.add(source);
      if (!within(namespace, root) || !within(source, namespace) ||
          protectedPaths.some(pin => overlaps(source, pin))) continue;
      const ownerRoot = paths.relative(root, namespace).split(paths.sep);
      if (!pipeline || !/^pipeline-[a-f0-9]{32}$/u.test(pipeline.id) || ownerRoot[1] !== pipeline.id ||
          ownerRoot.length > 3 || ownerRoot.length === 3 && !/^source-[a-f0-9-]{36}$/u.test(ownerRoot[2])) continue;
      if (!run || run.pipelineId !== pipeline.id || run.repositoryId !== pipeline.repositoryId ||
          run.historicalOnly || run.imported || run.retainedOwners || !terminalRuns.has(run.status) ||
          !date(run.completedAt) || !hash.test(run.sourceCommit) || pipeline.preparationHold ||
          !Array.isArray(run.commands) || !run.commands.every(command => terminalCommands.has(command?.status) &&
            !command.repair && !command.resourceRepair && Array.isArray(command.attempts) &&
            command.attempts.every(attempt => attempt?.closureConfirmed === true))) continue;
      if (!Array.isArray(recordedPaths) || !recordedPaths.map(key).includes(source) ||
          !receipt || key(receipt.directory) !== source || receipt.sourceCommit !== run.sourceCommit ||
          typeof expectedOwner !== 'string' || !expectedOwner || receipt.owner !== expectedOwner ||
          key(receipt.repository) !== key(verifiedRepository) ||
          key(receipt.commonDirectory) !== key(verifiedCommonDirectory)) continue;
      if (disposition === 'retired') {
        if (!hash.test(pipeline.removedSourceCommit) || pipeline.removedSourceCommit !== run.retiredBySourceCommit ||
            !date(run.retiredAt) || !claim.namespaceDetached) continue;
      } else if (disposition === 'superseded') {
        if (!successors.some(successor => successor.pipelineId === pipeline.id &&
            successor.repositoryId === pipeline.repositoryId && successor.id !== run.id &&
            successor.previousRunId === run.id && !successor.imported && !successor.historicalOnly &&
            successor.sourceCommit !== run.sourceCommit && hash.test(successor.sourceCommit) &&
            date(successor.startedAt) && Date.parse(successor.startedAt) >= Date.parse(run.completedAt))) continue;
      } else continue;
      selected.set(source, { directory, disposition, pipelineId: pipeline.id, runId: run.id,
        sourceCommit: run.sourceCommit, configRevision: run.configRevision });
    }
    for (const source of selected.keys()) {
      if ([...seen].some(other => other !== source && overlaps(other, source))) {
        throw Error('Overlapping checkout custody claims');
      }
    }
    return [...selected.values()];
  };
}

module.exports = { createCheckoutSelector };
