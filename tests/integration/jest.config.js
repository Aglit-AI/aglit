/**
 * Jest configuration for integration tests.
 * These tests run in node environment and don't need browser mocks.
 */
const path = require('path');

module.exports = {
  testEnvironment: 'node',
  rootDir: path.resolve(__dirname, '../..'),
  setupFilesAfterEnv: ['<rootDir>/tests/integration/setup.js'],
  testMatch: ['<rootDir>/tests/integration/**/*.test.js'],
  testPathIgnorePatterns: ['/node_modules/'],
  testTimeout: 30000,
  maxWorkers: 1,
  forceExit: true,
};
