/**
 * Jest configuration for integration tests.
 * These tests run in node environment and don't need browser mocks.
 */
const path = require('path');

const runTvE2E = process.env.RUN_TV_E2E === 'true' || process.env.RUN_TV_E2E === '1';
const apiTestMatch = [
  '<rootDir>/packages/desktop-app/api/src/**/*.test.js',
  '<rootDir>/packages/desktop-app/api/src/**/*.test.ts',
];

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: path.resolve(__dirname, '../../..'),
  roots: ['<rootDir>/packages/desktop-app/api/src'],
  setupFilesAfterEnv: ['<rootDir>/packages/desktop-app/api/jest.integration.setup.js'],
  testMatch: runTvE2E
    ? [
        '<rootDir>/packages/desktop-app/api/src/services/tool/first-party-providers/tv/tv-tool.e2e.test.ts',
      ]
    : apiTestMatch,
  testPathIgnorePatterns: [
    '/node_modules/',
    '/tmp-home/',
    '/packages/desktop-app/api/dist/',
    '/packages/public-api/dist/',
    '/packages/desktop-app/api/src/services/remote/session-crypto.e2e.test.ts',
    '/packages/desktop-app/api/src/services/remote/remote-session-crypto.e2e.test.ts',
    '/packages/desktop-app/api/src/services/voice/voice-session-service.e2e.test.ts',
    '/packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/avatar-tool-voice.e2e.test.ts',
    '/packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/avatar-custom-appearance.e2e.test.ts',
    '/packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/avatar-tool.e2e.test.ts',
    '/packages/desktop-app/api/src/services/agent/agent-management-service.e2e.test.ts',
    '/packages/desktop-app/api/src/services/chat/queue-message.e2e.test.ts',
    '/packages/desktop-app/api/src/services/provider/adapters/partial-streaming.e2e.test.ts',
    '/packages/desktop-app/api/src/services/voice/voice-language-detection.e2e.test.ts',
    '/packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-click-drag.e2e.test.ts',
    '/packages/desktop-app/api/src/services/remote/remote-access-subdomain.e2e.test.ts',
    '/packages/desktop-app/api/src/services/profile/browser-profile-service.e2e.test.ts',
    '/packages/desktop-app/api/src/services/voice/voice-intent-classifier.e2e.test.ts',
    '/packages/desktop-app/api/src/services/remote/remote-chat-session-continuation.e2e.test.ts',
    '/packages/desktop-app/api/src/services/remote/remote-chat-terminal-stream.e2e.test.ts',
  ],
  testTimeout: 120000,
  maxWorkers: runTvE2E ? 3 : process.env.CI ? 1 : '50%',
  forceExit: true,
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  modulePathIgnorePatterns: [
    '<rootDir>/extracted-asar/',
    '<rootDir>/tmp-home/',
    '<rootDir>/.build-locks/',
    '<rootDir>/.deploy-state/',
    '<rootDir>/.deploy-locks/',
    '<rootDir>/.deploy-logs/',
  ],
  // Look for modules in both root and desktop-app node_modules
  modulePaths: ['<rootDir>/node_modules', '<rootDir>/packages/desktop-app/node_modules'],
  moduleNameMapper: {
    // Map @aglit-ai packages to their TypeScript source so ts-jest can transform them
    '^@aglit-ai/types$': '<rootDir>/packages/types/src/index.ts',
    '^@aglit-ai/crypto$': '<rootDir>/packages/crypto/src/index.ts',
    '^@aglit-ai/sdk$': '<rootDir>/packages/sdk/src/index.ts',
    '^@aglit-ai/testing$': '<rootDir>/packages/testing/src/index.ts',
    '^@api/(.*)$': '<rootDir>/packages/desktop-app/api/src/$1',
    // Fix ESM .js extension imports by mapping to .ts
    '^(\\.{1,2}/.*)\\.js$': '$1',
    // Map tsyringe to the workspace symlink
    '^tsyringe$': '<rootDir>/node_modules/tsyringe',
    '^reflect-metadata$': '<rootDir>/node_modules/reflect-metadata',
  },
  // Transform ESM packages - include @aglit-ai packages
  transformIgnorePatterns: ['/node_modules/(?!(@aglit-ai)/)'],
  transform: {
    // Transform TS files including those in @aglit-ai packages
    '^.+\\.(ts|tsx)$': [
      'ts-jest',
      {
        tsconfig: path.resolve(__dirname, 'tsconfig.integration.json'),
      },
    ],
  },
};
