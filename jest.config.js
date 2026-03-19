module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: [
    '<rootDir>/packages/desktop-app/api/src/**/*.unit.test.ts',
    '<rootDir>/packages/desktop-app/src/**/*.unit.test.ts',
    '<rootDir>/packages/desktop-app/electron/**/*.unit.test.ts',
    '<rootDir>/packages/default-workspace/src/**/*.unit.test.ts',
    '<rootDir>/packages/chrome-extension/**/*.test.js',
  ],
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
