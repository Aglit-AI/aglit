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
    '<rootDir>/tests',
  ],
  testMatch: [
    // Unit tests (mocked dependencies) - currently none, but ready for future tests
    '<rootDir>/packages/desktop-app/src/**/*.test.+(ts|tsx|js)',
    '<rootDir>/packages/desktop-app/electron/**/*.test.+(ts|tsx|js)',
    '<rootDir>/tests/unit/**/*.test.+(ts|tsx|js)',
    '<rootDir>/tests/integration/**/*.test.+(ts|tsx|js)',
  ],
  // Exclude from test runs
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/packages/desktop-app/dist-electron/',
    '<rootDir>/packages/desktop-app/dist/',
    '<rootDir>/tests/e2e/',
  ],
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', {
      tsconfig: path.resolve(__dirname, 'tsconfig.test.json'),
    }],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/packages/desktop-app/src/$1',
    '^electron/(.*)$': '<rootDir>/packages/desktop-app/electron/$1',
    '^tests/(.*)$': '<rootDir>/tests/$1',
  },
  collectCoverageFrom: [
    'packages/desktop-app/src/**/*.{ts,tsx}',
    '!packages/desktop-app/src/**/*.d.ts',
    '!packages/desktop-app/src/main.tsx',
    '!packages/desktop-app/src/vite-env.d.ts'
  ],
  coverageDirectory: '<rootDir>/packages/desktop-app/coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  coverageThreshold: {
    global: {
      branches: 75,
      functions: 80,
      lines: 80,
      statements: 80
    },
    // Higher coverage requirements for critical components
    'packages/desktop-app/src/hooks/': {
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90
    },
    'packages/desktop-app/src/services/': {
      branches: 85,
      functions: 85,
      lines: 85,
      statements: 85
    }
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
