const path = require('path');

const ignoredRepositoryTrees = [
  '<rootDir>/extracted-asar/',
  '<rootDir>/release/',
  '<rootDir>/packages/desktop-app/dist/',
  '<rootDir>/packages/desktop-app/dist-dev/',
  '<rootDir>/packages/desktop-app/dist-electron/',
  '<rootDir>/packages/desktop-app/dist-dev-electron/',
  '<rootDir>/packages/desktop-app/extracted-asar/',
  '<rootDir>/packages/public-api/remote-access-dist/',
  '<rootDir>/packages/default-workspace/dist/',
  '<rootDir>/.deploy-state/',
  '<rootDir>/.deploy-locks/',
  '<rootDir>/.deploy-logs/',
  '<rootDir>/.wrangler/',
  '<rootDir>/aglit-ai-worktrees/',
];

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  // Keep haste-map from crawling packaged applications and generated bundles. A focused test
  // should index source trees only; crawling the entire repository has repeatedly exhausted the
  // default V8 heap before a single test executes.
  roots: [
    '<rootDir>/packages/desktop-app/api/src',
    '<rootDir>/packages/desktop-app/src',
    '<rootDir>/packages/desktop-app/electron',
    '<rootDir>/packages/default-workspace/src',
    '<rootDir>/packages/chrome-extension',
    '<rootDir>/packages/web-app/src',
    '<rootDir>/packages/public-api/src',
  ],
  testMatch: [
    '<rootDir>/packages/desktop-app/api/src/**/*.unit.test.ts',
    '<rootDir>/packages/desktop-app/src/**/*.unit.test.ts',
    '<rootDir>/packages/desktop-app/electron/**/*.unit.test.ts',
    '<rootDir>/packages/default-workspace/src/**/*.unit.test.ts',
    '<rootDir>/packages/chrome-extension/**/*.test.js',
    '<rootDir>/packages/web-app/src/**/*.test.ts',
    '<rootDir>/packages/web-app/src/**/*.test.tsx',
  ],
  transform: {
    '^.+\\.(ts|tsx)$': [
      'ts-jest',
      {
        tsconfig: path.resolve(__dirname, 'packages/desktop-app/tsconfig.test.json'),
        diagnostics: { warnOnly: true },
      },
    ],
  },
  modulePathIgnorePatterns: ignoredRepositoryTrees,
  watchPathIgnorePatterns: ignoredRepositoryTrees,
  testPathIgnorePatterns: ignoredRepositoryTrees,
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  maxWorkers: 1,
  workerIdleMemoryLimit: '512MB',
  maxConcurrency: 2,
};
