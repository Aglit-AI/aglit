module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  roots: ['<rootDir>/src', '<rootDir>/electron'],
  testMatch: [
    // Unit tests (mocked dependencies) - currently none, but ready for future tests
    '<rootDir>/src/**/*.test.+(ts|tsx|js)',
    '<rootDir>/electron/**/*.test.+(ts|tsx|js)',
  ],
  // Exclude from test runs
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/dist-electron/',
    '<rootDir>/dist/',
  ],
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', {
      tsconfig: 'tsconfig.json',
    }],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^electron/(.*)$': '<rootDir>/electron/$1',
  },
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
