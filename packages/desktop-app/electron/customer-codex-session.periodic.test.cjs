const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'aglit-periodic-auth-'));
  fs.chmodSync(home, 0o700);
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let tick, timers = 0, clears = 0, unrefs = 0, refreshes = 0, allowed = true;
  let expired = false, failRead = false, blocked, readCalls = 0;
  let tokens = { account_id: 'fixture', access_token: 'original', refresh_token: 'fixture', id_token: 'fixture' };
  const buffers = [];
  const bytes = () => Buffer.from(JSON.stringify({ auth_mode: 'chatgpt', tokens }));
  const deps = {
    home, binding: 'periodic-fixture', legacyRoots: [],
    async assertOwner() { if (!allowed) throw Error('Revoked fixture owner'); },
    async credential() {
      readCalls++;
      if (blocked) await blocked;
      if (failRead) throw Error('Temporary fixture read failure');
      const b = bytes(); buffers.push(b); return b;
    },
    rotateCredential(b) { tokens = JSON.parse(b.toString('utf8')).tokens; },
  };
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, 'customer-codex-session.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  vm.runInThisContext('(function(require,exports,setInterval,clearInterval){' + source + '\n})')(
    id => id === '../../model-proxy-service/src/server' ? {
      codexAccessTokenExpiresSoon: () => expired,
      async refreshCustomerCodexSession(_home, save) {
        refreshes++;
        const replacement = Buffer.from(JSON.stringify({ auth_mode: 'chatgpt', tokens: { ...tokens, access_token: 'renewed' } }));
        try { await save(replacement); expired = false; return true; } finally { replacement.fill(0); }
      },
    } : require(id),
    exports,
    (fn, delay) => { assert.equal(delay, 60000); tick = fn; timers++; return { unref() { unrefs++; } }; },
    () => { clears++; },
  );
  return {
    deps, acquire: exports.acquireCustomerCodexSession,
    get tick() { return tick; },
    get counts() { return { timers, clears, unrefs, refreshes }; },
    get buffers() { return buffers; },
    get readCalls() { return readCalls; },
    set expired(v) { expired = v; }, set allowed(v) { allowed = v; }, set failRead(v) { failRead = v; },
    set blocked(v) { blocked = v; },
  };
}
const drain = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };

test('one unreferenced periodic check per original owner refreshes only near expiry and stops at last release',
  { skip: process.platform !== 'darwin' }, async t => {
    const f = fixture(t);
    const a = await f.acquire(f.deps);
    const b = await f.acquire(f.deps);
    t.after(async () => { await a.close(); await b.close(); });
    assert.equal(typeof f.tick, 'function', 'Original refresh owner must schedule a periodic expiry check');
    assert.deepEqual(f.counts, { timers: 1, clears: 0, unrefs: 1, refreshes: 0 });
    await f.tick(); await drain();
    assert.equal(f.counts.refreshes, 0, 'Fresh credentials must not trigger OAuth rotation');
    f.expired = true;
    await f.tick(); await drain();
    assert.equal(f.counts.refreshes, 1);
    assert.ok(f.buffers.every(b => b.every(byte => byte === 0)), 'Periodic credential buffers must be wiped');
    await a.close(); assert.equal(f.counts.clears, 0);
    await b.close(); assert.equal(f.counts.clears, 1);
    await f.tick(); await drain();
    assert.equal(f.counts.refreshes, 1, 'A retained timer callback cannot revive a closed owner');
  });

test('slow checks do not overlap and final release waits for the already-owned check',
  { skip: process.platform !== 'darwin' }, async t => {
    const f = fixture(t);
    const a = await f.acquire(f.deps);
    let resume; f.blocked = new Promise(resolve => { resume = resolve; });
    assert.equal(typeof f.tick, 'function');
    const before = f.readCalls;
    f.tick(); f.tick(); await drain();
    assert.equal(f.readCalls, before + 1, 'A second timer tick must not start another credential read');
    let closed = false;
    const closing = a.close().then(() => { closed = true; });
    await drain(); assert.equal(closed, false);
    resume(); await closing;
    assert.equal(f.counts.clears, 1);
    assert.ok(f.buffers.every(b => b.every(byte => byte === 0)));
  });

test('transient or revoked-owner checks never leak a rejection or refresh another account',
  { skip: process.platform !== 'darwin' }, async t => {
    const f = fixture(t);
    const a = await f.acquire(f.deps);
    t.after(() => a.close());
    assert.equal(typeof f.tick, 'function');
    f.failRead = true; await f.tick(); await drain();
    f.failRead = false; f.allowed = false; f.expired = true;
    await f.tick(); await drain();
    assert.equal(f.counts.refreshes, 0);
    f.allowed = true;
    await f.tick(); await drain();
    assert.equal(f.counts.refreshes, 1, 'An unchanged owner can recover from a transient check failure');
  });
