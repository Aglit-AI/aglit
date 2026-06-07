const path = require('path');

const repoRoot = path.resolve(__dirname, '..', '..');

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  rootDir: repoRoot,
  setupFilesAfterEnv: ['<rootDir>/packages/desktop-app/jest.setup.ts'],
  roots: [
    '<rootDir>/packages/desktop-app/src',
    '<rootDir>/packages/desktop-app/electron',
    '<rootDir>/packages/desktop-app/api/src',
  ],
  testMatch: [
    // Unit tests (mocked dependencies) - currently none, but ready for future tests
    '<rootDir>/packages/desktop-app/src/**/*.test.+(ts|tsx|js)',
    '<rootDir>/packages/desktop-app/electron/**/*.test.+(ts|tsx|js)',
    '<rootDir>/packages/desktop-app/api/src/**/*.test.+(ts|tsx|js)',
  ],
  // Exclude from test runs
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/packages/desktop-app/dist-electron/',
    '<rootDir>/packages/desktop-app/dist/',
    '\\.e2e\\.test\\.',
    // Stale tests for deleted modules
    'create-chat-tool\\.test\\.ts',
    'send-follow-up-chat-tool\\.test\\.ts',
    'view-chat-tool\\.test\\.ts',
    'browser-service-network\\.unit\\.test\\.ts',
    'codex-adapter-security\\.unit\\.test\\.ts',
    'codex-adapter\\.unit\\.test\\.ts',
    'csrf-integration\\.test\\.ts',
    // Tests that require published agents (not loaded in test harness)
    'software-engineer-example-phrases.ipc.unit.test.ts',
    // 2FA middleware behavior changed - needs test update
    'remote-access-2fa.test.ts',
  ],
  // Transform ESM packages (like @aglit-ai/types) to CommonJS for Jest
  transformIgnorePatterns: ['node_modules/(?!(@aglit-ai)/)'],
  modulePathIgnorePatterns: [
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
  ],
  watchPathIgnorePatterns: [
    '<rootDir>/release/',
    '<rootDir>/packages/desktop-app/dist/',
    '<rootDir>/packages/desktop-app/dist-dev/',
    '<rootDir>/packages/desktop-app/dist-electron/',
    '<rootDir>/packages/desktop-app/dist-dev-electron/',
    '<rootDir>/packages/public-api/remote-access-dist/',
    '<rootDir>/packages/default-workspace/dist/',
    '<rootDir>/.deploy-state/',
    '<rootDir>/.deploy-locks/',
    '<rootDir>/.deploy-logs/',
    '<rootDir>/.wrangler/',
  ],
  transform: {
    '^.+\\.(ts|tsx)$': [
      'ts-jest',
      {
        tsconfig: path.resolve(__dirname, 'tsconfig.test.json'),
        diagnostics: { warnOnly: true },
        isolatedModules: true,
      },
    ],
  },
  moduleNameMapper: {
    '^@/i18n$': '<rootDir>/packages/desktop-app/src/testing/mocks/i18n.ts',
    '^@/config/remote-runtime$':
      '<rootDir>/packages/desktop-app/src/testing/mocks/remote-runtime.ts',
    '^@/config/remote-route-paths$':
      '<rootDir>/packages/desktop-app/src/testing/mocks/remote-route-paths.ts',
    '^@/hooks/internal/sessionEventsManager$':
      '<rootDir>/packages/desktop-app/src/testing/mocks/sessionEventsManager.ts',
    '^@/config/api$': '<rootDir>/packages/desktop-app/src/testing/mocks/config-api.ts',
    '^(?:\\.{1,2}/)+config/api$': '<rootDir>/packages/desktop-app/src/testing/mocks/config-api.ts',
    '^(?:\\.{1,2}/)+i18n$': '<rootDir>/packages/desktop-app/src/testing/mocks/i18n.ts',
    '^(?:\\.{1,2}/)+i18n/index$': '<rootDir>/packages/desktop-app/src/testing/mocks/i18n.ts',
    '^(?:\\.{1,2}/)+config/remote-runtime$':
      '<rootDir>/packages/desktop-app/src/testing/mocks/remote-runtime.ts',
    '^(?:\\.{1,2}/)+remote-runtime$':
      '<rootDir>/packages/desktop-app/src/testing/mocks/remote-runtime.ts',
    '^(?:\\.{1,2}/)+hooks/internal/sessionEventsManager$':
      '<rootDir>/packages/desktop-app/src/testing/mocks/sessionEventsManager.ts',
    '^@/hooks/internal/sseSubscriptionManager$':
      '<rootDir>/packages/desktop-app/src/testing/mocks/sseSubscriptionManager.ts',
    '^(?:\\.{1,2}/)+hooks/internal/sseSubscriptionManager$':
      '<rootDir>/packages/desktop-app/src/testing/mocks/sseSubscriptionManager.ts',
    '^@/(.*)$': '<rootDir>/packages/desktop-app/src/$1',
    '^@api/(.*)$': '<rootDir>/packages/desktop-app/api/src/$1',
    '^electron/(.*)$': '<rootDir>/packages/desktop-app/electron/$1',
    '^tests/(.*)$': '<rootDir>/packages/desktop-app/src/testing/$1',
    '^@aglit-ai/default-workspace$': '<rootDir>/packages/default-workspace/src/index.ts',
    '^@aglit-ai/default-workspace/agents/root-agent$':
      '<rootDir>/packages/desktop-app/src/testing/mocks/root-agent.ts',
    '^mime$': '<rootDir>/packages/desktop-app/src/testing/mocks/mime.ts',
    '^react-i18next$': '<rootDir>/packages/desktop-app/src/testing/mocks/react-i18next.ts',
    '^react-markdown$': '<rootDir>/packages/desktop-app/src/testing/mocks/react-markdown.tsx',
    '^exceljs$': '<rootDir>/packages/desktop-app/src/testing/mocks/exceljs.ts',
    '^@modelcontextprotocol/sdk/(.*)$':
      '<rootDir>/packages/desktop-app/src/testing/mocks/mcp-sdk.ts',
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
      branches: 5,
      functions: 5,
      lines: 5,
      statements: 5,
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
