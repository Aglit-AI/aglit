const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const launcherSource = fs.readFileSync(path.join(__dirname, 'launch-electron.js'), 'utf8');
const generationRoot = path.resolve('C:/test-generations');
const currentEntry = path.join(generationRoot, 'old', 'desktop-app', 'electron', 'runtime-supervisor.js');
const nextEntry = path.join(generationRoot, 'new', 'desktop-app', 'electron', 'main.js');

function createLauncher({ controllerSendError = null, controllerSendThrows = false } = {}) {
  const watcher = new EventEmitter();
  const child = new EventEmitter();
  const watcherMessages = [];
  const childMessages = [];
  const processCalls = [];
  const files = new Map();
  watcher.argv = ['node', 'launch-electron.js', currentEntry];
  watcher.pid = 45678;
  watcher.env = { NODE_ENV: 'development' };
  watcher.platform = process.platform;
  watcher.connected = true;
  watcher.cwd = () => path.dirname(generationRoot);
  watcher.send = message => watcherMessages.push(message);
  watcher.exit = code => processCalls.push(['exit', code]);
  child.connected = true;
  child.pid = 12345;
  child.send = (message, callback) => {
    childMessages.push(message);
    if (message.type === 'replace-development-controller' && controllerSendThrows) {
      throw controllerSendError;
    }
    callback?.(message.type === 'replace-development-controller' ? controllerSendError : null);
  };
  child.kill = signal => processCalls.push(['kill', signal]);
  const fakeFs = {
    existsSync: () => true,
    mkdirSync: () => {},
    writeFileSync: (filePath, contents) => files.set(filePath, String(contents)),
    readFileSync: filePath => {
      if (path.basename(filePath) === 'owner.json') {
        return files.get(filePath);
      }
      return Buffer.from(
        path.basename(filePath) === 'runtime-generation-supervisor.js' &&
          filePath.includes(`${path.sep}new${path.sep}`)
          ? 'new-controller'
          : 'unchanged-bootstrap'
      );
    },
    realpathSync: filePath => filePath,
    renameSync: (from, to) => {
      files.set(to, files.get(from));
      files.delete(from);
    },
    unlinkSync: filePath => files.delete(filePath),
    rmdirSync: () => {},
  };
  const fakeRequire = name => {
    if (name === 'fs') return fakeFs;
    if (name === 'child_process') return { spawn: () => child };
    if (name === 'electron') return 'electron-test';
    if (name === './prepare-dev-electron-dist') return { prepareDevElectronDist: () => ({}) };
    if (name === './prepare-dev-runtime-emulation') {
      return {
        prepareDevRuntimeEmulationRoot: () => ({
          runtimeRoot: 'runtime-test',
          resourcesRoot: 'resources-test',
          reused: true,
        }),
      };
    }
    if (name === './utils/electron-dist-paths') {
      return { resolveElectronMainEntry: () => currentEntry };
    }
    if (name.endsWith('local-dev-node-ca')) return { configureLocalDevNodeCa: () => null };
    if (name.endsWith('package.json')) return { version: 'test' };
    return require(name);
  };
  vm.runInNewContext(launcherSource, {
    require: fakeRequire,
    process: watcher,
    __dirname,
    console: { log() {}, warn() {}, error() {} },
    Buffer,
    setTimeout,
  });
  child.emit('message', {
    type: 'development-supervisor-ready',
    developmentControllerHandoffVersion: 1,
  });
  return { watcher, child, watcherMessages, childMessages, processCalls, files };
}

test('adopts the controller before candidate runtime verification', async () => {
  const launcher = createLauncher();
  launcher.watcher.emit('message', {
    type: 'replace-development-generation',
    id: 'candidate-1',
    entryPath: nextEntry,
  });
  assert.deepEqual(launcher.childMessages.map(message => message.type), [
    'replace-development-controller',
  ]);
  launcher.child.emit('message', {
    type: 'development-controller-result',
    id: 'candidate-1',
    success: true,
  });
  await Promise.resolve();
  assert.deepEqual(launcher.childMessages.map(message => message.type), [
    'replace-development-controller',
    'replace-development-generation',
  ]);
  launcher.child.emit('message', {
    type: 'development-generation-result',
    id: 'candidate-1',
    success: true,
  });
  await Promise.resolve();
  assert.equal(launcher.watcherMessages.at(-1).success, true);
  const retainedOwner = [...launcher.files.values()].map(value => JSON.parse(value))[0];
  assert.equal(retainedOwner.controllerPath, path.join(path.dirname(nextEntry), 'runtime-supervisor.js'));
  assert.deepEqual(launcher.processCalls, []);
});

test('failed controller preflight does not verify the candidate or stop the owner', async () => {
  const launcher = createLauncher();
  launcher.watcher.emit('message', {
    type: 'replace-development-generation',
    id: 'candidate-2',
    entryPath: nextEntry,
  });
  launcher.child.emit('message', {
    type: 'development-controller-result',
    id: 'candidate-2',
    success: false,
    error: 'Standby health failed',
  });
  await Promise.resolve();
  assert.equal(launcher.childMessages.length, 1);
  assert.equal(launcher.watcherMessages.at(-1).success, false);
  assert.match(launcher.watcherMessages.at(-1).error, /Standby health failed/);
  const retainedOwner = [...launcher.files.values()].map(value => JSON.parse(value))[0];
  assert.equal(retainedOwner.controllerPath, currentEntry);
  assert.deepEqual(launcher.processCalls, []);
});

for (const controllerSendThrows of [false, true]) test(
  `ambiguous controller ${controllerSendThrows ? 'throw' : 'callback'} retains the candidate`,
  async () => {
    const launcher = createLauncher({ controllerSendError: new Error('IPC send uncertain'), controllerSendThrows });
    launcher.watcher.emit('message', {
      type: 'replace-development-generation',
      id: 'candidate-3',
      entryPath: nextEntry,
    });
    await Promise.resolve();
    assert.deepEqual(launcher.childMessages.map(message => message.type), [
      'replace-development-controller',
    ]);
    assert.equal(launcher.watcherMessages.at(-1).success, false);
    assert.match(launcher.watcherMessages.at(-1).error, /IPC send uncertain/);
    const retainedOwner = [...launcher.files.values()].map(value => JSON.parse(value))[0];
    assert.equal(retainedOwner.controllerPath, path.join(path.dirname(nextEntry), 'runtime-supervisor.js'));
    assert.deepEqual(launcher.processCalls, []);
  }
);