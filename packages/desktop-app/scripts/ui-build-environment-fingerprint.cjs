'use strict';
const path = require('node:path');
const { fingerprint: buildFingerprint } = require('../../../scripts/build/pipeline-environment-fingerprint.cjs');

// Share the operator-root provenance, parser/expansion and actual Node identity
// with the other Nx surfaces. Only the resulting digest is printed.
function fingerprint({ repoRoot = path.resolve(__dirname, '../../..'), env = process.env, mode = 'production' } = {}) {
  return buildFingerprint('desktop-app', { root: repoRoot, env, mode });
}
if (require.main === module) process.stdout.write(fingerprint() + '\n');
module.exports = { fingerprint };
