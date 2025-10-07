const fs = require('node:fs');
const path = require('node:path');

const repoRoot = __dirname;

const packageNodeModules = (function collectWorkspaceNodeModules() {
  const packagesDir = path.join(repoRoot, 'packages');
  if (!fs.existsSync(packagesDir)) {
    return [];
  }

  return fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(packagesDir, entry.name, 'node_modules'))
    .filter((candidate) => fs.existsSync(candidate));
})();

const candidateSearchPaths = [
  path.join(repoRoot, 'node_modules'),
  ...packageNodeModules,
];

function loadConventionalConfig() {
  try {
    return require('@commitlint/config-conventional');
  } catch (primaryError) {
    for (const candidate of candidateSearchPaths) {
      try {
        const resolvedPath = require.resolve('@commitlint/config-conventional', {
          paths: [candidate],
        });

        return require(resolvedPath);
      } catch (_) {
        // Continue searching other locations.
      }
    }

    throw primaryError;
  }
}

const baseConfig = loadConventionalConfig();

module.exports = {
  ...baseConfig,
  rules: {
    ...(baseConfig.rules ?? {}),
    'subject-max-length': [2, 'always', 100],
    'type-enum': [
      2,
      'always',
      [
        'build',
        'chore',
        'ci',
        'docs',
        'feat',
        'fix',
        'perf',
        'refactor',
        'revert',
        'style',
        'test',
        'security',
      ],
    ],
  },
};
