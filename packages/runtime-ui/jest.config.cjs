'use strict';
module.exports = {
  testEnvironment: 'jsdom',
  testMatch: ['<rootDir>/src/**/*.test.tsx'],
  maxWorkers: 1,
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      tsconfig: { module: 'CommonJS', jsx: 'react-jsx', esModuleInterop: true },
      // Full package type-check validates the original ESM source.
      // The transformer supplies Vite's test environment for Jest's CJS runtime.
      diagnostics: { ignoreCodes: [1343] },
      astTransformers: { before: ['<rootDir>/scripts/jest-import-meta.cjs'] },
    }],
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@aglit-ai/types$': '<rootDir>/../types/src/index.ts',
    '^@aglit-ai/types/(.*)$': '<rootDir>/../types/src/$1',
    '\\.(css|less|scss)$': '<rootDir>/scripts/jest-style-mock.cjs',
  },
  setupFiles: ['<rootDir>/scripts/jest-setup.cjs'],
};
