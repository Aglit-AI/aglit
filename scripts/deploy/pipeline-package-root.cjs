'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Frozen releases and original operator configuration can predate the source
// rename. Select one manifest-backed package without moving state or credentials.
function pipelinePackageRoot(root) {
  const matches = ['pipeline-app', 'pipeline'].map(name => path.join(root, 'packages', name))
    .filter(directory => fs.existsSync(path.join(directory, 'package.json')));
  if (matches.length !== 1) throw Error('One reviewed Pipeline source package required');
  return matches[0];
}
module.exports = { pipelinePackageRoot };
