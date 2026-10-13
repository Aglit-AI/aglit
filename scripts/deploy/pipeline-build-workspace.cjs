'use strict';
const path = require('node:path');

function buildWorkspace(config, releaseId) {
  if (!config || !path.isAbsolute(config.stateDirectory) ||
      typeof releaseId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(releaseId) ||
      releaseId === '.' || releaseId === '..') throw Error('Invalid build workspace identity');
  const base = config.buildDirectory || path.join(path.dirname(config.stateDirectory), 'builds', 'pipeline');
  if (!path.isAbsolute(base)) throw Error('Build directory must be absolute');
  const root = path.join(base, 'jobs', releaseId);
  return {
    base, root,
    source: path.join(root, 'source'),
    outputs: path.join(root, 'outputs'),
    manifest: path.join(root, 'build.json'),
    cache: path.join(base, 'cache'),
  };
}

module.exports = { buildWorkspace };
