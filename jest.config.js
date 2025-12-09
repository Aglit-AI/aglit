module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node', // deploy.js is Node.js-based
  rootDir: '.', // Relative to project root
  testMatch: ['<rootDir>/tests/unit/**/*.test.ts'],
  transform: {
    '^.+\\.(ts|tsx)$': 'ts-jest',
  },
  globals: {
    'ts-jest': {
      tsconfig: 'packages/desktop-app/tsconfig.test.json',
    },
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
};
