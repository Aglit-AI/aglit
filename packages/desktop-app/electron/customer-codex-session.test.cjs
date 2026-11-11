const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = ts.transpileModule(
  fs.readFileSync(path.join(__dirname, 'customer-codex-session.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } },
).outputText;
const exportsObject = {};
vm.runInThisContext('(function(require, exports) {' + source + '\n})')(
  id => id === '../../model-proxy-service/src/server'
    ? { codexAccessTokenExpiresSoon: () => false }
    : require(id),
  exportsObject,
);
const { acquireCustomerCodexSession: acquire } = exportsObject;

function account(t) {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-refresh-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return {
    home,
    binding: 'test-owner',
    legacyRoots: [],
    assertOwner: async () => {},
    credential: () => Buffer.from(JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { account_id: 'fake', access_token: 'fake', refresh_token: 'fake', id_token: 'fake' },
    })),
    rotateCredential: () => assert.fail('Unexpected credential rotation'),
  };
}

test('concurrent sends share the account lock and keep it until the last close', { skip: process.platform !== 'darwin' }, async t => {
  const deps = account(t);
  let credentialReads = 0;
  const { promise: entered, resolve: enter } = Promise.withResolvers();
  const { promise: proceed, resolve: resume } = Promise.withResolvers();
  const read = deps.credential;
  deps.credential = async () => {
    credentialReads++;
    enter();
    await proceed;
    return read();
  };

  const first = acquire(deps);
  await entered;
  const second = acquire(deps);
  const competing = acquire({ ...deps, binding: 'different-owner' });
  const results = Promise.allSettled([first, second, competing]);
  await new Promise(resolve => setImmediate(resolve));
  resume();

  const [a, b, c] = await results;
  t.after(async () => {
    await Promise.all([a, b, c].map(result => result.value?.close()));
  });
  assert.equal(a.status, 'fulfilled', a.reason?.message);
  assert.equal(b.status, 'fulfilled', b.reason?.message);
  assert.equal(c.status, 'rejected');
  assert.match(c.reason.message, /Original guest ChatGPT session unavailable/);
  assert.equal(credentialReads, 1);
  await a.value.close();
  await b.value.assertCurrent();
  await b.value.close();
  const reopened = await acquire(deps);
  await reopened.close();
});

async function holdLock(t, home) {
  const file = path.join(home, '.aglit-refresh.lock');
  const child = spawn(process.execPath, ['-e', `
    const fs = require('node:fs');
    const fd = fs.openSync(process.argv[1], fs.constants.O_RDWR | fs.constants.O_CREAT | 0x20, 0o600);
    process.stdin.resume();
    process.stdin.on('end', () => fs.closeSync(fd));
    process.send('locked');
  `, file], { stdio: ['pipe', 'ignore', 'inherit', 'ipc'] });
  const exited = once(child, 'exit');
  const stop = async () => { child.stdin.end(); await exited; };
  t.after(stop);
  await Promise.race([
    once(child, 'message'),
    exited.then(() => assert.fail('Lock holder exited before acquiring the lock')),
  ]);
  return stop;
}

test('a short-lived lock in another process delays the send and then lets it proceed', { skip: process.platform !== 'darwin' }, async t => {
  const deps = account(t);
  const release = await holdLock(t, deps.home);
  const { promise: attempted, resolve: attempt } = Promise.withResolvers();
  let ownerChecks = 0;
  deps.assertOwner = async () => { if (++ownerChecks === 3) attempt(); };
  const pending = acquire(deps);
  const readiness = await Promise.race([
    attempted.then(() => 'retried'),
    pending.then(() => 'acquired early', error => error),
  ]);
  assert.equal(readiness, 'retried');
  await release();
  const session = await pending;
  await session.close();
});

test('a persistent cross-process lock fails with a retryable explanation', { skip: process.platform !== 'darwin' }, async t => {
  const deps = account(t);
  await holdLock(t, deps.home);
  deps.credential = () => assert.fail('Read credentials without exclusive lock');
  await assert.rejects(acquire(deps), { code: 'AGLIT_CODEX_REFRESH_BUSY' });
});
