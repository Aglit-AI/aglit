// Integration test setup file (node environment, no browser mocks needed)
// This setup is minimal since integration tests run in node environment

// Import reflect-metadata for tsyringe (used in ImageAnalysisTool and other DI-based tools)
require('reflect-metadata');

if (!process.env.AGLIT_USER_DATA_PATH && process.env.NODE_ENV !== 'production') {
  const path = require('path');
  const os = require('os');
  const home = os.homedir();
  let userDataPath;
  if (process.platform === 'darwin') {
    userDataPath = path.join(home, 'Library', 'Application Support', 'Aglit AI (Dev)');
  } else if (process.platform === 'win32') {
    userDataPath = path.join(
      process.env.APPDATA || path.join(home, 'AppData', 'Roaming'),
      'Aglit AI (Dev)'
    );
  } else {
    userDataPath = path.join(home, '.config', 'Aglit AI (Dev)');
  }
  process.env.AGLIT_USER_DATA_PATH = userDataPath;
}

if (!process.env.AGLIT_SDK_BYPASS_XPC) {
  process.env.AGLIT_SDK_BYPASS_XPC = '1';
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
