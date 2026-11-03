import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = fs.readFileSync(new URL('./customer-host-platform-adapter.ts', import.meta.url), 'utf8');
const { finishCustomerHostComputerSetup: finish } =
  await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64'));
const controls = { state: 'running', canStart: false, canStop: true, canRestart: true };
const signal = () => new AbortController().signal;
function fixture(platform, { loggedIn = true, alreadyReady = false, validates = true } = {}) {
  const calls = [], computers = [{ id: 'original', name: 'Original', platform, environment: 'production', controls }];
  let complete = alreadyReady;
  const setup = () => ({ vm: { configuration: { state: complete ? 'ready' : 'installed' },
    runtime: { state: 'ready' }, nativeValidation: { state: complete ? 'validated' : 'unverified' } } });
  const adapter = { version: 2, platform, environment: 'production',
    async listComputers() { return computers; },
    async createComputer() { calls.push('create'); const next = { id: 'new', name: 'New', platform, environment: 'production', controls }; computers.push(next); return next; },
    async getSetupState(id) { calls.push('state:' + id); return setup(); },
    async hasCodexLogin(id) { calls.push('login:' + id); return loggedIn; },
    async signInCodex(id) { calls.push('oauth:' + id); loggedIn = true; },
    async bootstrapComputer(id) { calls.push('bootstrap:' + id); complete = validates; },
    async selectComputer(id) { calls.push('select:' + id); },
  };
  return { adapter, calls, computers };
}
for (const platform of ['mac', 'windows']) {
  test(platform + ': missing login automatically runs OAuth before bootstrap', async () => {
    const { adapter, calls } = fixture(platform, { loggedIn: false });
    const result = await finish(adapter, 'original', signal());
    assert.equal(result.state, 'ready');
    assert.deepEqual(calls, ['state:original', 'login:original', 'oauth:original', 'login:original',
      'bootstrap:original', 'state:original', 'select:original']);
  });
}
test('ready reopen keeps the existing login and skips bootstrap', async () => {
  const { adapter, calls } = fixture('mac', { alreadyReady: true, loggedIn: false });
  assert.equal((await finish(adapter, 'original', signal())).state, 'ready');
  assert.deepEqual(calls, ['state:original', 'select:original']);
});
test('script exit without native validation does not open product UI', async () => {
  const { adapter, calls } = fixture('windows', { validates: false });
  assert.equal((await finish(adapter, 'original', signal())).state, 'needs-attention');
  assert.ok(!calls.includes('select:original'));
});
test('failed sign-in cannot advance to bootstrap', async () => {
  const { adapter, calls } = fixture('mac', { loggedIn: false });
  adapter.signInCodex = async () => {};
  await assert.rejects(finish(adapter, 'original', signal()), /sign-in did not finish/);
  assert.ok(!calls.includes('bootstrap:original'));
});
test('cancellation after bootstrap cannot open product UI', async () => {
  const { adapter, calls } = fixture('windows'); const cancellation = new AbortController();
  adapter.bootstrapComputer = async () => { cancellation.abort(); };
  await assert.rejects(finish(adapter, 'original', cancellation.signal), { name: 'AbortError' });
  assert.ok(!calls.includes('select:original'));
});
test('unknown computer cannot reach credentials or bootstrap', async () => {
  const { adapter, calls } = fixture('mac');
  await assert.rejects(finish(adapter, 'foreign', signal()), /Original native computer/);
  assert.deepEqual(calls, []);
});

test('Canary cannot resume or bootstrap a production computer', async () => {
  const { adapter, calls } = fixture('mac'); adapter.environment = 'canary';
  await assert.rejects(finish(adapter, 'original', signal()), /Original native computer/);
  assert.deepEqual(calls, []);
});
