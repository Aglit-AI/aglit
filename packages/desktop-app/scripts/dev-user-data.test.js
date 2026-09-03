const assert = require('node:assert/strict');
const test = require('node:test');

const { applyDevUserDataIsolation, getDefaultDevUserDataPath } = require('./dev-user-data');

test('local dev replaces a packaged app user-data path with the isolated dev path', () => {
  const env = {
    NODE_ENV: 'development',
    AGLIT_USER_DATA_PATH: '/Users/test/Library/Application Support/Aglit AI',
    AGLIT_ELECTRON_USER_DATA_PATH: '/tmp/prod-profile',
  };

  const result = applyDevUserDataIsolation(env, {
    platform: 'darwin',
    homeDir: '/Users/test',
  });

  assert.deepEqual(result, {
    userDataPath: '/Users/test/Library/Application Support/Aglit AI (Dev)',
    electronUserDataPath: '/Users/test/Library/Application Support/Aglit AI (Dev)',
  });
  assert.equal(env.AGLIT_USER_DATA_PATH, result.userDataPath);
  assert.equal(env.AGLIT_ELECTRON_USER_DATA_PATH, result.electronUserDataPath);
  assert.equal(env.SERVER_PORT, '55217');
  assert.equal(env.REMOTE_ACCESS_SERVER_PORT, '55218');
  assert.equal(env.AGLIT_DEV_WITH_ELECTRON, '1');
});

test('dedicated dev overrides remain available for isolated test runs', () => {
  const env = {
    AGLIT_DEV_USER_DATA_PATH: '/tmp/aglit-dev-data',
    AGLIT_DEV_ELECTRON_USER_DATA_PATH: '/tmp/aglit-dev-profile',
  };

  applyDevUserDataIsolation(env, { platform: 'linux', homeDir: '/home/test' });

  assert.equal(env.AGLIT_USER_DATA_PATH, '/tmp/aglit-dev-data');
  assert.equal(env.AGLIT_ELECTRON_USER_DATA_PATH, '/tmp/aglit-dev-profile');
});

test('production launch environments are left unchanged', () => {
  const env = { NODE_ENV: 'production', AGLIT_USER_DATA_PATH: '/prod/data' };
  assert.equal(applyDevUserDataIsolation(env), null);
  assert.equal(env.AGLIT_USER_DATA_PATH, '/prod/data');
});

test('the dev orchestrator can override an inherited production marker', () => {
  const env = {
    NODE_ENV: 'production',
    AGLIT_USER_DATA_PATH: '/prod/data',
    SERVER_PORT: '49217',
  };

  applyDevUserDataIsolation(env, {
    force: true,
    platform: 'darwin',
    homeDir: '/Users/test',
  });

  assert.equal(env.AGLIT_USER_DATA_PATH, '/Users/test/Library/Application Support/Aglit AI (Dev)');
  assert.equal(env.SERVER_PORT, '55217');
  assert.equal(env.AGLIT_DEV_WITH_ELECTRON, '1');
});

test('generic packaged ports cannot leak into local dev', () => {
  const env = {
    SERVER_PORT: '49217',
    REMOTE_ACCESS_SERVER_PORT: '49218',
    AGLIT_DEV_WITH_ELECTRON: '0',
    AGLIT_DEV_SERVER_PORT: '56217',
    AGLIT_DEV_ELECTRON_ENABLED: '0',
  };

  applyDevUserDataIsolation(env, { platform: 'linux', homeDir: '/home/test' });

  assert.equal(env.SERVER_PORT, '56217');
  assert.equal(env.REMOTE_ACCESS_SERVER_PORT, '55218');
  assert.equal(env.AGLIT_DEV_WITH_ELECTRON, '0');
});

test('derives the platform-specific development data root', () => {
  assert.equal(
    getDefaultDevUserDataPath({ platform: 'win32', env: { APPDATA: 'C:\\Data' }, homeDir: 'C:\\U' }),
    'C:\\Data/Aglit AI (Dev)'
  );
  assert.equal(
    getDefaultDevUserDataPath({ platform: 'linux', env: {}, homeDir: '/home/test' }),
    '/home/test/.config/Aglit AI (Dev)'
  );
});
