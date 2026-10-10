'use strict';

// Use the package's published resource manifest for staging, packaging and validation.
exports.rootSkillRuntimeResources = require('../../../root-workspace/package.json').files.filter(
  file => /^skills\/[^/]+\/(?:[^/]+\/)*[^/]+\.md$/.test(file)
);
