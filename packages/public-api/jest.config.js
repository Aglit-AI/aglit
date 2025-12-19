module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/__tests__/**/*.test.ts'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }], // Directly configure ts-jest
    '^.+\\.(js|jsx|mjs|cjs)$': 'babel-jest', // Babel-jest for all JS variants
  },
  transformIgnorePatterns: [
    // Do NOT ignore @aglit-ai packages in node_modules
    '/node_modules/(?!@aglit-ai).+\\.(js|jsx|mjs|cjs|ts|tsx)$',
  ],
  moduleNameMapper: {
    '^\\./docs/docs-examples$': '<rootDir>/../types/src/docs/docs-examples.ts',
    '^\\./generated/docs-examples$': '<rootDir>/../types/src/docs/docs-examples.ts',
  },
};
