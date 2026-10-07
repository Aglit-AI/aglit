'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { generateKeyPairSync } = require('node:crypto');
const { pollDevice, readConfig, acquireHostLock, saveLedger } = require('./managed-vm-recovery.cjs');
const { install } = require('./install-managed-vm-recovery.cjs');
function harness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'host-recovery-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = { api_origin: 'https://unused.invalid/', platform: 'mac', hypervisor: '/unused/tart', state_directory: path.join(root, 'state'), devices: [] };
  const device = { device_id: 'enrolled', vm_name: 'Allowed VM', key_path: path.join(root, 'existing.pem') };
  config.devices.push(device);
  const request = { device_id: device.device_id, request_id: 'one', status: 'queued', expires_at: new Date(Date.now() + 5 * 60_000).toISOString(), poll_interval_seconds: 60 };
  let restarts = 0, loseAck = false, failRestart = false;
  const outcomes = [];
  const dependencies = {
    async post(operation, body) {
      if (operation === 'poll') return { restart: request };
      outcomes.push(body);
      if (loseAck) throw Error('Lost acknowledgement');
      return {};
    },
    async restart() { restarts++; if (failRestart) throw Error('Hypervisor refused'); },
  };
  return { root, config, device, request, dependencies, outcomes, get restarts() { return restarts; },
    set loseAck(value) { loseAck = value; }, set failRestart(value) { failRestart = value; } };
}
test('lost outcome acknowledgement and repeated polling restart exactly once', async t => {
  const h = harness(t);
  h.loseAck = true;
  await assert.rejects(pollDevice(h.config, h.device, h.dependencies));
  h.loseAck = false;
  await pollDevice(h.config, h.device, h.dependencies);
  await pollDevice(h.config, h.device, h.dependencies);
  assert.equal(h.restarts, 1);
  assert.deepEqual(h.outcomes.map(o => o.status), ['restart_started', 'restart_started', 'restart_started']);
});
test('crash after durable attempting marker never repeats destructive operation', async t => {
  const h = harness(t);
  fs.mkdirSync(h.config.state_directory);
  saveLedger(path.join(h.config.state_directory, 'enrolled.json'), { request_id: 'one', status: 'attempting' });
  await pollDevice(h.config, h.device, h.dependencies);
  assert.equal(h.restarts, 0);
  assert.equal(h.outcomes[0].status, 'failed');
});
test('failed hypervisor operation is reported and never repeated for same delivery', async t => {
  const h = harness(t);
  h.failRestart = true;
  await pollDevice(h.config, h.device, h.dependencies);
  await pollDevice(h.config, h.device, h.dependencies);
  assert.equal(h.restarts, 1);
  assert.equal(h.outcomes[1].status, 'failed');
});
test('wrong target, unknown command, expired and malformed deliveries have no restart effects', async t => {
  for (const change of [r => { r.device_id = 'other'; }, r => { r.command = 'execute'; },
    r => { r.expires_at = new Date(0).toISOString(); }, r => { r.poll_interval_seconds = 1; },
    r => { r.request_id = '../outside'; }]) {
    const h = harness(t); change(h.request);
    await assert.rejects(pollDevice(h.config, h.device, h.dependencies), /Invalid restart delivery/);
    assert.equal(h.restarts, 0); assert.equal(h.outcomes.length, 0);
  }
});
test('atomic host lock excludes parallel polls and deployments', t => {
  const h = harness(t);
  const release = acquireHostLock(h.root);
  assert.equal(acquireHostLock(h.root), null);
  release();
  const next = acquireHostLock(h.root);
  assert.equal(typeof next, 'function'); next();
});
test('configuration rejects origins and bindings outside closed enrolled contract', t => {
  const h = harness(t);
  const filename = path.join(h.root, 'config.json');
  for (const change of [c => { c.api_origin = 'http://unused.invalid'; }, c => { c.api_origin = 'https://unused.invalid/path'; },
    c => { c.devices[0].vm_name = '-option'; }, c => { c.devices.push(c.devices[0]); }, c => { c.command = 'shell'; }]) {
    const config = structuredClone(h.config); change(config);
    fs.writeFileSync(filename, JSON.stringify(config));
    assert.throws(() => readConfig(filename));
  }
});
test('provisioning reuses existing device key and merges other host VMs', t => {
  const h = harness(t);
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const target = (id, name = id) => ({ deviceId: id, vmName: name, deviceIdentity: { privateKeyBase64: Buffer.from(key).toString('base64') } });
  const input = targets => ({ guestTargets: targets, apiOrigin: h.config.api_origin, hypervisor: h.config.hypervisor });
  const options = { root: h.root, platform: 'mac', configureOnly: true };
  install(input([target('first')]), options);
  const result = install(input([target('second')]), options);
  const config = readConfig(result.configPath);
  assert.deepEqual(config.devices.map(d => d.device_id), ['first', 'second']);
  assert.equal(fs.readFileSync(config.devices[0].key_path, 'utf8'), key.toString());
  assert.equal(fs.statSync(config.devices[0].key_path).mode & 0o777, 0o600);
  const before = fs.readFileSync(result.configPath, 'utf8');
  assert.throws(() => install(input([target('third', 'first')]), options), /unique/);
  assert.equal(fs.readFileSync(result.configPath, 'utf8'), before);
  assert.throws(() => install({ ...input([target('first')]), apiOrigin: 'https://different.invalid/' }, options), /scope differs/);
});

test('Windows provisioning protects the directory before writing device key material', t => {
  const h = harness(t);
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const states = [];
  install({ apiOrigin: h.config.api_origin, hypervisor: h.config.hypervisor,
    guestTargets: [{ deviceId: 'windows', vmName: 'Enrolled', deviceIdentity: { privateKeyBase64: Buffer.from(key).toString('base64') } }],
  }, { root: h.root, platform: 'win', run(executable, args) {
    assert.equal(executable, h.config.hypervisor);
    assert.equal(args[2], '-EncodedCommand');
    states.push(fs.existsSync(path.join(h.root, 'windows.pem')));
  } });
  assert.deepEqual(states, [false, true]);
});
