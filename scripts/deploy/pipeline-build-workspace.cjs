'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { pipelineRoot } = require('./pipeline-build-lane.cjs');

function artifactRoot(config) {
  const root = config.artifactDirectory || config.buildDirectory || (fs.existsSync(path.join(config.stateDirectory, 'artifacts')) ? path.join(config.stateDirectory, 'artifacts') : path.join(pipelineRoot(config), 'releases'));
  if (!path.isAbsolute(root) || path.resolve(root) === path.parse(root).root ||
      path.resolve(root) === path.resolve(config.repo || config.stateDirectory) ||
      path.resolve(root) === path.resolve(config.stateDirectory)) throw Error('Invalid artifact directory');
  return path.resolve(root);
}

function buildWorkspace(config, releaseId) {
  if (!config || !path.isAbsolute(config.stateDirectory) ||
      typeof releaseId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(releaseId) ||
      releaseId === '.' || releaseId === '..') throw Error('Invalid build workspace identity');
  const base = artifactRoot(config);
  if (!path.isAbsolute(base)) throw Error('Build directory must be absolute');
  const root = path.join(base, 'jobs', releaseId);
  return {
    base, root,
    // Git registrations and authored source are never children of a purgeable job.
    source: path.join(pipelineRoot(config), 'release-tooling', releaseId, 'source'),
    legacySource: path.join(path.dirname(config.stateDirectory), 'pipeline-sources', releaseId),
    outputs: path.join(root, 'outputs'),
    manifest: path.join(root, 'build.json'),
    cache: path.join(base, 'cache'),
  };
}

module.exports = { buildWorkspace, artifactRoot };
