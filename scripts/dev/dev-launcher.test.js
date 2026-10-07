const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const { selectDevCommands } = require('./dev');
const { scripts } = require('../../package.json');

test('Unix launcher can execute the Bash syntax used by dev-tmux', { skip: process.platform === 'win32' }, () => {
  const { command } = selectDevCommands({ platform: 'linux' });
  const result = spawnSync(command, ['-c', '[[ "$1" == "aglit" ]] && read -r value <<< "$1" && printf "%s" "$value"', '--', 'aglit'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'aglit');
});

test('Unix launcher accepts the actual tmux script syntax without starting services', { skip: process.platform === 'win32' }, () => {
  for (const platform of ['linux', 'darwin']) {
    const { command, args } = selectDevCommands({ platform });
    const result = spawnSync(command, ['-n', ...args], {
      cwd: path.resolve(__dirname, '../..'),
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
  }
});

function launchScript(scriptName) {
  const source = fs.readFileSync(path.join(__dirname, 'dev.js'), 'utf8');
  const module = { exports: {} };
  const env = {};
  const launches = [];
  const requireStub = name => name === 'child_process'
    ? {
        spawn(command, args, options) {
          launches.push({ command, args, options, env: { ...env } });
          return { on() {} };
        },
        spawnSync() { throw new Error('Default presets must not run GCP setup.'); },
      }
    : require(name);
  requireStub.main = module;
  vm.runInNewContext(source, {
    module,
    require: requireStub,
    __dirname,
    process: { platform: 'linux', execPath: process.execPath, argv: scripts[scriptName].split(' '), env },
  });
  assert.equal(launches.length, 1);
  return launches[0];
}

test('root presets launch the intended services without cloud setup', () => {
  const defaultLaunch = launchScript('dev');
  assert.equal(defaultLaunch.command, 'bash');
  assert.equal(defaultLaunch.env.AGLIT_DEV_WITH_PUBLIC_API, '1');
  assert.equal(defaultLaunch.env.AGLIT_DEV_WITH_WEB, '1');
  assert.equal(defaultLaunch.env.AGLIT_DEV_WITH_MOBILE, '0');
  assert.equal(defaultLaunch.env.AGLIT_DEV_BOOT_MOBILE_SIMULATOR, '0');
  assert.equal(launchScript('dev:all').env.AGLIT_DEV_WITH_MOBILE, '1');
  assert.equal(launchScript('dev:web').env.AGLIT_DEV_WITH_PUBLIC_API, '1');
  assert.equal(launchScript('dev:web').env.AGLIT_DEV_WITH_WEB, '1');
});
