module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@api/(.*)$': '<rootDir>/src/$1',
    '^@aglit-ai/default-workspace$': '<rootDir>/../../default-workspace/src/index.ts',
    '^@aglit-ai/default-workspace/(.*)$': '<rootDir>/../../default-workspace/src/$1',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  // Transform ESM packages (like @aglit-ai/types) to CommonJS for Jest
  transformIgnorePatterns: ['node_modules/(?!(@aglit-ai)/)'],
  testMatch: ['**/__tests__/**/*.ts', '**/*.(test|spec).ts'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.d.ts', '!src/index.ts'],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  globals: {
    'ts-jest': {
      tsconfig: {
        types: ['jest', 'node'],
      },
    },
  },
};
