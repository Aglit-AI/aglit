// Import reflect-metadata for tsyringe
require('reflect-metadata');

// Set up any global test configuration here
// Note: Don't mock console.log for integration tests - we want to see the output
global.console = {
  ...console,
  error: console.error,
  warn: console.warn,
  info: console.info,
  debug: console.debug,
};