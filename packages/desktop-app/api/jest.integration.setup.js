// Integration test setup file (node environment, no browser mocks needed)
// This setup is minimal since integration tests run in node environment

// Import reflect-metadata for tsyringe (used in ImageAnalysisTool and other DI-based tools)
require('reflect-metadata');

if (!process.env.AGLIT_USER_DATA_PATH && process.env.NODE_ENV !== 'production') {
  process.env.AGLIT_USER_DATA_PATH = require('path').join(require('os').homedir(), '.aglit-ai-dev');
}

// Mock crypto.randomUUID if needed
if (!global.crypto) {
  global.crypto = {
    randomUUID: () => 'test-uuid-' + Math.random().toString(36).substr(2, 9),
  };
}

// Keep console output for integration tests to see provider responses
// (Unlike unit tests, integration tests benefit from visible output)

// Reset mocks between tests
beforeEach(() => {
  jest.clearAllMocks();
});
