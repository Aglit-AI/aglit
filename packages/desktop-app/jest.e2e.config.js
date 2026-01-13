module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/api/src', '<rootDir>/src'],
  testMatch: ['<rootDir>/**/**/*.e2e.test.+(ts|tsx|js)'],
  transform: {
    '^.+\\.(ts|tsx)$': 'ts-jest',
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  // Coverage for directly imported code (test harness, utilities)
  // Note: Server-side code hit via HTTP is NOT covered - requires server instrumentation
  collectCoverageFrom: [
    'api/src/testing/**/*.ts',
    'api/src/services/tool/tool-provider-types.ts',
    '!**/*.test.ts',
    '!**/*.e2e.test.ts',
  ],
  coverageDirectory: 'coverage-e2e',
  coverageProvider: 'v8',
  maxWorkers: 3,
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/api/src/services/remote/remote-chat-session-continuation.e2e.test.ts',
    '<rootDir>/api/src/services/remote/remote-chat-terminal-stream.e2e.test.ts',
    '<rootDir>/api/src/services/remote/session-crypto.e2e.test.ts',
    '<rootDir>/api/src/services/tool/first-party-providers/desktop/tools/desktop-recording-livestream.e2e.test.ts',
    '<rootDir>/api/src/services/tool/first-party-providers/desktop/tools/desktop-stream-replay.e2e.test.ts',
    '<rootDir>/api/src/services/tool/first-party-providers/desktop/tools/desktop-cad.e2e.test.ts',
    '<rootDir>/api/src/services/tool/first-party-providers/desktop/tools/desktop-click-drag.e2e.test.ts',
    '<rootDir>/api/src/services/tool/first-party-providers/desktop/tools/desktop-window-positioning.e2e.test.ts',
    '<rootDir>/api/src/services/tool/first-party-providers/terminal/tools/terminal-interactive.e2e.test.ts',
    '<rootDir>/api/src/services/tool/first-party-providers/terminal/tools/terminal-stream-replay.e2e.test.ts',
    '<rootDir>/src/pages/tools/browser-tool-builder.e2e.test.ts',
    '<rootDir>/src/software-engineer-yahoo.e2e.test.ts',
  ],
  testTimeout: 200000, // 3+ minutes for E2E tests
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  globals: {
    'ts-jest': {
      tsconfig: 'tsconfig.json',
    },
  },
};
