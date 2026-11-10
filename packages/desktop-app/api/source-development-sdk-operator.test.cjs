const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { transformSync } = require('esbuild');

const sourceDirectory = '/canonical/packages/desktop-app/api';
const root = '/private/source-dev';
const profile = root + '/profile';
const configPath = profile + '/ipc/sdk-ipc.json';
const appPath = root + '/source-app';
const nativeMain = root + '/watched-generations/current/desktop-app/electron/main.js';
const executable = '/canonical/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron';
const executableBytes = Buffer.from('fixture executable');
const compiled = transformSync(fs.readFileSync(path.join(__dirname, 'source-development-sdk-operator.ts'), 'utf8'),
  { loader: 'ts', format: 'cjs' }).code;

function fixture(options = {}) {
  const env = { NODE_ENV: 'development', AGLIT_DEV_COMPUTER_USE_ROOT: root,
    AGLIT_API_SDK_IPC_CONFIG_PATH: configPath, ...options.env };
  const receipt = { root, profile, executable,
    sha256: createHash('sha256').update(executableBytes).digest('hex'), ...options.receipt };
  const manifest = { name: 'aglit-computer-use-source', main: nativeMain, ...options.manifest };
  const mockFs = {
    realpathSync(file) { return options.symlink === file ? file + '-other' : file; },
    readFileSync(file) {
      if (file === path.join(appPath, 'package.json')) return JSON.stringify(manifest);
      if (file === executable) return executableBytes;
      throw Error('Unexpected read');
    },
    lstatSync(file) { return { dev: 1, ino: file.length, uid: 501, mode: file === profile ? 0o700 : 0o600,
      nlink: 1, isDirectory: () => file !== configPath, isFile: () => file === configPath,
      isSymbolicLink: () => false }; },
  };
  const module = { exports: {}, ...(options.parentMain ? { parent: { filename: options.parentMain } } : {}) };
  const mockRequire = Object.assign(id => {
    if (id === 'node:fs') return mockFs;
    if (id === 'electron') return { app: { isPackaged: options.packaged ?? false, getAppPath: () => appPath } };
    if (id === '../shared/computer-use-development.cjs') return { readComputerUseDevelopment: () => receipt };
    return require(id);
  }, { main: options.missingMain ? undefined : { filename: options.bootstrapMain ?? options.main ?? nativeMain },
    cache: options.missingMain ? {} : { [options.main ?? nativeMain]: { filename: options.main ?? nativeMain } } });
  vm.runInNewContext(compiled, { module, exports: module.exports, require: mockRequire,
    __dirname: sourceDirectory, process: { env, argv: ['electron', options.argv ?? appPath],
      type: 'browser', platform: 'darwin', execPath: options.execPath ?? executable, getuid: () => 501 } });
  return { api: module.exports, env, configure: () => module.exports.configureSourceDevelopmentSdkOperator(profile, configPath) };
}

test('external source module recognizes the actual manifest-bound native main', () => {
  const f = fixture(); f.configure();
  assert.equal(f.api.isSourceDevelopmentSdkRuntime(), true);
  assert.equal(f.api.isSourceDevelopmentSdkOperator({ path: '/agents', socket: { remoteAddress: '127.0.0.1' } }, profile), true);
  assert.equal(f.api.isSourceDevelopmentSdkOperator({ path: '/remote-access/agents', socket: { remoteAddress: '127.0.0.1' } }, profile), false);
  assert.equal(f.api.isSourceDevelopmentSdkOperator({ path: '/agents', socket: { remoteAddress: '192.0.2.1' } }, profile), false);
  f.env.AGLIT_MANAGED_RUNTIME = '1';
  assert.equal(f.api.isSourceDevelopmentSdkOperator({ path: '/agents', socket: { remoteAddress: '127.0.0.1' } }, profile), false);
});

for (const [label, options] of Object.entries({
  'manifest points to another generation': { manifest: { main: nativeMain.replace('/current/', '/other/') } },
  'missing native main': { missingMain: true },
  'source file claims to be native main': { main: sourceDirectory + '/main.js', manifest: { main: sourceDirectory + '/main.js' } },
  'native main is a symlink': { symlink: nativeMain },
  'different source app': { argv: root + '/other-app' },
  'receipt belongs to another root': { receipt: { root: '/other' } },
  'executable identity differs': { execPath: '/other/electron' },
  'executable hash differs': { receipt: { sha256: 'bad' } },
  'installed package': { packaged: true },
  'enrolled runtime': { env: { AGLIT_MANAGED_DEVICE: '1' } },
})) {
  test('source operator rejects ' + label, () => {
    const f = fixture(options); f.configure();
    assert.equal(f.api.isSourceDevelopmentSdkRuntime(), false);
  });
}

test('loaded native main binds the manifest when require.main is its bootstrap', () => {
  const f = fixture({ bootstrapMain: '/electron/default_app.asar/main.js' });
  f.configure();
  assert.equal(f.api.isSourceDevelopmentSdkRuntime(), true);
});
test('an unrelated loaded module cannot claim the manifest main', () => {
  const f = fixture({ main: '/unrelated/main.js' });
  f.configure();
  assert.equal(f.api.isSourceDevelopmentSdkRuntime(), false);
});
