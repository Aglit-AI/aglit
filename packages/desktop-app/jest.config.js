module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  roots: ['<rootDir>/src', '<rootDir>/tests', '<rootDir>/electron', '<rootDir>/shared'],
  testMatch: [
    // Unit tests (mocked dependencies)
    '<rootDir>/tests/unit/**/*.+(ts|tsx|js)',
    // Integration tests (real API calls) - exclude from default npm test
    // '<rootDir>/tests/integration/**/*.+(ts|tsx|js)',
    // E2E tests run separately with Playwright
    // '<rootDir>/tests/e2e/**/*.spec.+(ts|tsx|js)',
  ],
  // Exclude integration and e2e from default test run
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/tests/integration/',
    '<rootDir>/tests/e2e/',
    '<rootDir>/dist-electron/',
    '<rootDir>/dist-test/'
  ],
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', {
      tsconfig: 'tsconfig.test.json',
    }],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^electron/(.*)$': '<rootDir>/electron/$1',
    '^shared/(.*)$': '<rootDir>/shared/$1',
    '^tests/(.*)$': '<rootDir>/tests/$1',
  },
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'],
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/**/*.d.ts',
    '!src/main.tsx',
    '!src/vite-env.d.ts'
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  coverageThreshold: {
    global: {
      branches: 75,
      functions: 80,
      lines: 80,
      statements: 80
    },
    // Higher coverage requirements for critical components
    './src/hooks/': {
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90
    },
    './src/services/': {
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
