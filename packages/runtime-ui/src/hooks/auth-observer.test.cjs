const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');
const moduleFixture = { exports: {} };
vm.runInNewContext(transformSync(fs.readFileSync(path.join(__dirname, 'auth-observer.ts'), 'utf8'), {
  loader: 'ts', format: 'cjs',
}).code, { module: moduleFixture, exports: moduleFixture.exports, Promise, setTimeout, clearTimeout });
const { createAuthObserver } = moduleFixture.exports;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const deferred = () => { let resolve, reject; const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; }); return { promise, resolve, reject }; };
function fixture(options = {}) {
  let now = 0, sequence = 0, attached = 0, detached = 0, events;
  const timers = new Map(), users = [], signing = [];
  let resolved = 0;
  const clock = { now: () => now, schedule(callback, delay) {
    const id = ++sequence; timers.set(id, { callback, at: now + delay });
    return () => timers.delete(id);
  } };
  const observer = createAuthObserver({ clock, pollDurationMs: 6000,
    setUser: user => users.push(user), setResolved: () => resolved++, setSigningIn: value => signing.push(value),
    attachEvents(value) { events = value; attached++; return () => detached++; }, ...options });
  const advance = async milliseconds => {
    const until = now + milliseconds;
    for (;;) {
      const next = [...timers].filter(([, value]) => value.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at; timers.delete(next[0]); next[1].callback(); await flush();
    }
    now = until; await flush();
  };
  return { observer, users, signing, advance, events: () => events,
    stats: () => ({ attached, detached, timers: timers.size, resolved }) };
}

test('StrictMode cleanup before deferred startup does not suppress the remounted auth check', async () => {
  const f = fixture(); let reads = 0;
  const read = async () => { reads++; return 'current-user'; };
  f.observer.subscribe(read)();
  const release = f.observer.subscribe(read);
  await f.advance(0);
  assert.equal(reads, 1); assert.deepEqual(f.users, ['current-user']);
  assert.deepEqual(f.stats(), { attached: 2, detached: 1, timers: 0, resolved: 1 });
  release();
});

test('removing the first consumer preserves shared callbacks for remaining consumers', async () => {
  const f = fixture(); let remainingReads = 0;
  const releaseFirst = f.observer.subscribe(async () => 'first-user');
  const releaseLast = f.observer.subscribe(async () => { remainingReads++; return 'remaining-user'; });
  releaseFirst();
  assert.equal(f.stats().attached, 1); assert.equal(f.stats().detached, 0);
  f.events().complete(); await flush();
  assert.equal(remainingReads, 1); assert.deepEqual(f.users, ['remaining-user']);
  releaseLast(); assert.equal(f.stats().detached, 1); assert.equal(f.stats().timers, 0);
});

test('repeated sign-in attempts share one in-flight status read and one polling timer', async () => {
  const f = fixture(), read = deferred(); let reads = 0;
  const release = f.observer.subscribe(() => { reads++; return read.promise; });
  f.observer.poll(); f.observer.poll(); f.observer.poll(); await flush();
  assert.equal(reads, 1); assert.equal(f.stats().timers, 1);
  read.resolve(null); await flush();
  assert.equal(f.stats().timers, 2);
  f.observer.poll(); await f.advance(2000);
  assert.equal(reads, 2); assert.equal(f.stats().timers, 2);
  release();
});

test('the observation window ends without removing late native completion or focus handling', async () => {
  const f = fixture(); let reads = 0, user = null;
  const release = f.observer.subscribe(async () => { reads++; return user; });
  f.signing.push(true);
  f.observer.poll(); await flush(); await f.advance(20000);
  assert.equal(reads, 3); assert.equal(f.stats().timers, 0); assert.equal(f.stats().detached, 0);
  assert.equal(f.signing.at(-1), false, 'expired observation releases the renderer busy state');
  user = 'late-authorized-user'; f.events().complete(); await flush();
  assert.equal(f.users.at(-1), user);
  f.events().refresh(); await flush(); assert.equal(reads, 5);
  release();
});

test('account-server changes ignore old pending results and immediately clear the old account', async () => {
  const f = fixture(), old = deferred(); let reads = 0;
  const release = f.observer.subscribe(() => ++reads === 1 ? old.promise : Promise.resolve('new-server-user'));
  const check = f.observer.check(); await flush();
  f.events().changed(); await flush();
  assert.deepEqual(f.users, [null, 'new-server-user']);
  old.resolve('old-server-user'); await check;
  assert.equal(f.users.at(-1), 'new-server-user');
  release();
});

test('sign-out pauses observation and stale reads cannot restore the signed-out account', async () => {
  const f = fixture(), old = deferred(); let reads = 0;
  const release = f.observer.subscribe(() => ++reads === 1 ? old.promise : Promise.resolve('late-authorized-user'));
  const check = f.observer.check(); await flush();
  const resume = f.observer.pause();
  f.observer.poll(); f.events().complete(); await flush();
  old.resolve('signed-out-user'); await check;
  assert.equal(reads, 1); assert.deepEqual(f.users, []);
  resume(); resume();
  f.events().complete(); await flush();
  assert.deepEqual(f.users, ['late-authorized-user']);
  release();
});

test('OAuth errors stop status observation while preserving the mounted native callback', async () => {
  const f = fixture(); let user = null;
  const release = f.observer.subscribe(async () => user);
  f.observer.poll(); await flush();
  f.events().failed(); assert.equal(f.stats().timers, 0); assert.equal(f.stats().detached, 0);
  user = 'authorized-after-error'; f.events().complete(); await flush();
  assert.equal(f.users.at(-1), user); assert.equal(f.signing.at(-1), false);
  release();
});

test('last subscriber cleanup rejects pending results and a later mount refreshes independently', async () => {
  const f = fixture(), old = deferred();
  const release = f.observer.subscribe(() => old.promise);
  const check = f.observer.check(); await flush(); f.signing.push(true); release();
  assert.equal(f.signing.at(-1), false, 'last observer release leaves sign-in retryable on remount');
  old.resolve('unmounted-user'); await check; assert.deepEqual(f.users, []);
  const releaseAgain = f.observer.subscribe(async () => 'remounted-user');
  await f.advance(0); assert.deepEqual(f.users, ['remounted-user']);
  releaseAgain();
});

test('an old failed read cannot clear a newly authenticated account', async () => {
  const f = fixture(), old = deferred(); let reads = 0;
  const release = f.observer.subscribe(() => ++reads === 1 ? old.promise : Promise.resolve('current-user'));
  const check = f.observer.check(); await flush();
  f.events().complete(); await flush(); old.reject(Error('old request failed')); await check;
  assert.deepEqual(f.users, ['current-user']);
  release();
});

test('a hung status read cannot keep observation ownership after its window expires', async () => {
  const f = fixture(), old = deferred(); let reads = 0;
  const release = f.observer.subscribe(() => ++reads === 1 ? old.promise : Promise.resolve('current-user'));
  f.observer.poll(); await flush(); await f.advance(6000);
  assert.equal(f.stats().timers, 0); assert.equal(f.stats().detached, 0);
  assert.equal(f.signing.at(-1), false);
  f.events().refresh(); await flush();
  assert.deepEqual(f.users, ['current-user']);
  old.resolve('expired-status-user'); await flush();
  assert.deepEqual(f.users, ['current-user']);
  release();
});
