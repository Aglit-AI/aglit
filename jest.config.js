module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: [
    '<rootDir>/packages/desktop-app/api/src/**/*.unit.test.ts',
    '<rootDir>/packages/desktop-app/src/**/*.unit.test.ts',
    '<rootDir>/packages/desktop-app/electron/**/*.unit.test.ts',
    '<rootDir>/packages/published-agents/src/**/*.unit.test.ts',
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
