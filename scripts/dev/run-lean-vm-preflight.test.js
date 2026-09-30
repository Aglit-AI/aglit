const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {pruneStaleSessions, DAY_MS} = require('./prune-stale-sessions');

test('dev preflight retention deletes only isolated dev artifacts despite an inherited production prune path', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-preflight-isolation-'));
  const devData = path.join(tmp, 'Aglit AI (Dev)');
  const prodData = path.join(tmp, 'Aglit AI');
  const stale = data => path.join(data, 'sessions', 'old-proof');
  try {
    for (const data of [devData, prodData]) {
      fs.mkdirSync(stale(data), {recursive: true});
      fs.writeFileSync(path.join(stale(data), 'proof.txt'), 'retained proof');
      const at = new Date(Date.now() - 30 * DAY_MS);
      fs.utimesSync(stale(data), at, at);
    }
    const file = path.join(__dirname, 'run-lean-vm-preflight.js');
    const realRequire = createRequire(file);
    let invoked = false;
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      __dirname, console: {log() {}, warn() {}},
      process: {platform: 'darwin', env: {AGLIT_DEV_USER_DATA_PATH: devData, AGLIT_SESSION_PRUNE_DIR: path.join(prodData, 'sessions')}, exit(code) {throw Error('Unexpected exit '+code);}},
      require(id) {
        if (id === 'child_process') return {spawnSync(_command, _args, options) {
          invoked = true;
          pruneStaleSessions({sessionsDir: options.env.AGLIT_SESSION_PRUNE_DIR});
          return {status: 0};
        }};
        return realRequire(id);
      },
    }, {filename: file});
    assert.equal(invoked, true);
    assert.equal(fs.existsSync(stale(devData)), false);
    assert.equal(fs.readFileSync(path.join(stale(prodData), 'proof.txt'), 'utf8'), 'retained proof');
  } finally {fs.rmSync(tmp, {recursive: true, force: true});}
});
