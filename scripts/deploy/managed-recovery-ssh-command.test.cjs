const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { repairArgv, verifyGrant, execute, runBounded } = require('./managed-recovery-ssh-command.cjs');

test('Windows repair requires explicit grant and an absolute executable argv', async () => {
  for (const grant of [{}, { allowRepair: false }, { allowRepair: true, revoked: true }]) {
    assert.throws(() => repairArgv('exec ["C:\\\\Windows\\\\System32\\\\whoami.exe"]', grant));
  }
  for (const argv of [[], ['cmd.exe'], ['C:cmd.exe'], ['\\\\server\\cmd.exe'], ['C:\\Windows\\x.cmd'],
    ['C:\\Windows\\..\\cmd.exe'], ['C:\\Windows\\cmd.exe', null], ['C:\\Windows\\cmd.exe', '\0']]) {
    assert.throws(() => repairArgv(`exec ${JSON.stringify(argv)}`, { allowRepair: true }));
  }
  const argv = ['C:\\Windows\\System32\\whoami.exe'];
  assert.deepEqual(repairArgv(`exec ${JSON.stringify(argv)}`, { allowRepair: true }), argv);
  let calls = 0;
  for (const action of ['', 'health\nwhoami', 'disk; whoami', 'exec []', 'scp -t file', 'constructor']) {
    const result = await execute(action, {}, () => { calls++; });
    assert.equal(result.success, false);
  }
  assert.equal(calls, 0);
});

test('Windows grant is bound to the registered runtime key, target, and manager', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const fingerprint = crypto.createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
  const grant = { platform: 'win', targetDeviceId: 'ecc0ab8810cb1ebf', managerDeviceId: '17c125cde5b5f413',
    publicKeyFingerprint: fingerprint, runtimeKeyPath: 'C:\\Users\\User\\AppData\\Roaming\\Aglit AI\\app-rsa-key.pem' };
  const read = () => privateKey.export({ format: 'pem', type: 'pkcs8' });
  assert.doesNotThrow(() => verifyGrant(grant, read));
  for (const patch of [{ revoked: true }, { platform: 'mac' }, { targetDeviceId: grant.managerDeviceId },
    { targetDeviceId: 'unknown' }, { publicKeyFingerprint: 'a'.repeat(64) }, { runtimeKeyPath: 'C:\\temp\\key.pem' }]) {
    assert.throws(() => verifyGrant({ ...grant, ...patch }, read));
  }
});

test('diagnostics expose bounded process metadata without command lines', async () => {
  let call;
  const result = await execute('processes', {}, async argv => { call = argv; return { success: true }; });
  assert.equal(result.success, true);
  const script = Buffer.from(call.at(-1), 'base64').toString('utf16le');
  assert.match(script, /-First 40/);
  assert.doesNotMatch(script, /CommandLine/i);
  assert.equal(call[0], 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
});

function processStub(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => child.emit('close', 1);
  return child;
}

test('timeout kills the exact owned process tree and cannot return success', async () => {
  const child = processStub(1234);
  let calls = 0;
  const result = await runBounded(['C:\\Windows\\System32\\whoami.exe'], { timeoutMs: 5,
    spawnProcess(executable, args, options) {
      calls++;
      assert.equal(options.shell, false);
      if (calls === 1) return child;
      assert.equal(executable, 'C:\\Windows\\System32\\taskkill.exe');
      assert.deepEqual(args, ['/PID', '1234', '/T', '/F']);
      const killer = processStub(4321);
      setImmediate(() => { killer.emit('close', 0); child.emit('close', 0); });
      return killer;
    } });
  assert.equal(result.success, false);
  assert.equal(result.timedOut, true);
  assert.equal(calls, 2);
});

test('excessive output kills the owned tree and caps returned buffers', async () => {
  const child = processStub(2222);
  let calls = 0;
  const result = await runBounded(['C:\\Windows\\System32\\whoami.exe'], {
    spawnProcess() {
      if (++calls === 1) { setImmediate(() => child.stdout.write(Buffer.alloc(1048577))); return child; }
      const killer = processStub(3333);
      setImmediate(() => { killer.emit('close', 0); child.emit('close', 0); });
      return killer;
    } });
  assert.equal(result.success, false);
  assert.equal(result.outputLimitExceeded, true);
  assert.equal(result.output.length, 32768);
});
