const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: repoRoot,
  roots: ['<rootDir>/packages/mobile-app'],
  testMatch: ['<rootDir>/packages/mobile-app/**/*.unit.test.+(ts|tsx|js)'],
  transform: {
    '^.+\\.(ts|tsx)$': [
      'ts-jest',
      {
        tsconfig: path.resolve(__dirname, 'tsconfig.json'),
        diagnostics: { warnOnly: true },
      },
    ],
  },
  moduleNameMapper: {
    '^@aglit-ai/types$': '<rootDir>/packages/types/src/index.ts',
    '^@aglit-ai/types/(.*)$': '<rootDir>/packages/types/src/$1',
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  maxWorkers: 1,
  workerIdleMemoryLimit: '512MB',
  maxConcurrency: 2,
};
