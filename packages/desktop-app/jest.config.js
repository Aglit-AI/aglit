const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  rootDir: repoRoot,
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'],
  roots: [
    '<rootDir>/packages/desktop-app/src',
    '<rootDir>/packages/desktop-app/electron',
    '<rootDir>/packages/desktop-app/api/src',
    '<rootDir>/tests',
  ],
  testMatch: [
    // Unit tests (mocked dependencies) - currently none, but ready for future tests
    '<rootDir>/packages/desktop-app/src/**/*.test.+(ts|tsx|js)',
    '<rootDir>/packages/desktop-app/electron/**/*.test.+(ts|tsx|js)',
    '<rootDir>/packages/desktop-app/api/src/**/*.test.+(ts|tsx|js)',
    '<rootDir>/tests/unit/**/*.test.+(ts|tsx|js)',
    '<rootDir>/tests/integration/**/*.test.+(ts|tsx|js)',
    '<rootDir>/tests/ipc/**/*.test.+(ts|tsx|js)',
  ],
  // Exclude from test runs
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/packages/desktop-app/dist-electron/',
    '<rootDir>/packages/desktop-app/dist/',
    '<rootDir>/tests/e2e/',
  ],
  // Transform ESM packages (like @aglit-ai/types) to CommonJS for Jest
  transformIgnorePatterns: ['node_modules/(?!(@aglit-ai)/)'],
  transform: {
    '^.+\\.(ts|tsx)$': [
      'ts-jest',
      {
        tsconfig: path.resolve(__dirname, 'tsconfig.test.json'),
      },
    ],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/packages/desktop-app/src/$1',
    '^electron/(.*)$': '<rootDir>/packages/desktop-app/electron/$1',
    '^tests/(.*)$': '<rootDir>/tests/$1',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  collectCoverageFrom: [
    'packages/desktop-app/api/src/services/agent/**/*.{ts,tsx}',
    'packages/desktop-app/api/src/services/tool/**/*.{ts,tsx}',
    '!packages/desktop-app/api/src/services/**/*.test.{ts,tsx}',
    '!packages/desktop-app/api/src/services/**/*.spec.{ts,tsx}',
  ],
  coverageDirectory: '<rootDir>/packages/desktop-app/coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  coverageThreshold: {
    global: {
      branches: 30,
      functions: 35,
      lines: 35,
      statements: 35,
    },
    agent: {
      branches: 30,
      functions: 35,
      lines: 35,
      statements: 35,
    },
    tool: {
      branches: 30,
      functions: 35,
      lines: 35,
      statements: 35,
    },
  },
  testTimeout: 10000,
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],

  // Memory optimization settings
  maxWorkers: process.env.CI ? 1 : '50%',
  workerIdleMemoryLimit: '512MB',
  logHeapUsage: process.env.CI === 'true',
  detectOpenHandles: true,
  forceExit: true,

  // Use v8 coverage provider for better memory efficiency
  coverageProvider: 'v8',
};
