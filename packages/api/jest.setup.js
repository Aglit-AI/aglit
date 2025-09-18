// Import reflect-metadata for tsyringe
require('reflect-metadata');

// Set up any global test configuration here
global.console = {
  ...console,
  // Mock console.log for cleaner test output
  log: jest.fn(),
  error: console.error,
  warn: console.warn,
  info: console.info,
  debug: console.debug,
};