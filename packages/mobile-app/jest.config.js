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
        // Native TypeScript preserves JSX; component tests render mocked native
        // primitives through React without loading Expo's native runtime.
        babelConfig: {
          babelrc: false,
          configFile: false,
          presets: [[require.resolve('@babel/preset-react'), { runtime: 'automatic' }]],
          plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
        },
        diagnostics: { warnOnly: true },
      },
    ],
  },
  moduleNameMapper: {
    // DOM component tests must share the renderer's React instance.
    '^react$': '<rootDir>/node_modules/react',
    '^react/(.*)$': '<rootDir>/node_modules/react/$1',
    '^@aglit-ai/types$': '<rootDir>/packages/types/src/index.ts',
    '^@aglit-ai/types/(.*)$': '<rootDir>/packages/types/src/$1',
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  maxWorkers: 1,
  workerIdleMemoryLimit: '512MB',
  maxConcurrency: 2,
};
